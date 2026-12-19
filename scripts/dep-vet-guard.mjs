#!/usr/bin/env node
// dep-vet-guard.mjs — CI-side ECVP guard: fails when a push/PR ADDS a dependency
// whose name is not in the repo's own docs/vetted-external-code.md registry.
//
// This is the server-side twin of the local ecvp-install-gate.sh (which cloud /
// Codex sessions never inherit — hooks don't travel, CI does; same doctrine as
// the secret guard, workspace rule 12). Existing deps are grandfathered: only
// names ADDED in the examined range trigger. Adding a dep therefore requires
// adding its registry row in the same push — which is exactly the visibility
// the 2026-08-31 ingestion incident lacked (RCA:
// yabro-hq/docs/security/2026-08-31-ecvp-ingestion-rca.md).
//
// Usage: node scripts/dep-vet-guard.mjs <BASE_SHA> <HEAD_SHA>
//   BASE may be invalid (all-zero on branch creation) → falls back to HEAD^;
//   no parent at all (initial commit) → exits 0 with a loud note.
// Covers: package.json (deps/devDeps/optionalDeps/peerDeps, any dir outside
// node_modules), requirements*.txt, pyproject.toml (crude added-string scan —
// stated, not hidden). git+ deps on github.com/yabroexperiments auto-pass
// (our own shared packages, governed by their own repos' vetting).

import { execFileSync } from "node:child_process";

// --- registry matching -------------------------------------------------------
// A name counts as registered only if it is a BACKTICKED TOKEN in the ARTIFACT
// COLUMN of a table row — never anywhere else in the file.
//
// WHY (2026-11-29): this was `registry.toLowerCase().includes(name)` over the
// WHOLE document, so prose in any row's Conditions column vouched for a package
// that had no row of its own. famchat's `@anthropic-ai/sdk` row says "its
// `fetch` carries the same live-guard chokepoint as the OpenAI client", and that
// one clause made this guard report `openai` as registered for months, on a
// product with paying customers. Two separate censuses were fooled by the same
// substring test. A guard that answers a different question than the one asked
// is worse than no guard, because it reports green.
//
// There is deliberately NO prose fallback. A first attempt allowed any delimited
// word inside the Artifact cell, and the offline matrix caught it vouching for
// `sdk` off the words "LINE LIFF SDK" and for `anthropic` off its own row's
// description — the same defect, merely narrowed from the document to one cell.
// Being too strict fails loudly and tells you to add backticks; being too loose
// lets an unvetted dependency report green, which is what actually happened.
export function registryIndex(md) {
  const exact = new Set();
  for (const line of String(md || "").split("\n")) {
    if (!line.trimStart().startsWith("|")) continue;
    const cols = line.split("|");
    if (cols.length < 4) continue;             // not a data row
    const artifact = (cols[2] || "").trim();   // col 1 = Date, col 2 = Artifact
    if (!artifact) continue;
    if (/^[-:\s]+$/.test(artifact)) continue;  // header separator
    if (/^artifact$/i.test(artifact)) continue; // header itself
    // ONLY the FIRST backticked token: by convention a row opens with its
    // package name and then describes it, and the description is itself full of
    // backticked prose — file paths, call sites, sibling packages. Taking every
    // token let `playwright` register off the `@playwright/test` row's text and
    // `package.json` off any row that mentions it: narrower than the original
    // whole-file bug, identical in kind. Measured before tightening: across 186
    // direct dependency declarations in 36 repos, ZERO registered under
    // all-tokens but not under first-token-only, so this costs no coverage.
    const first = artifact.match(/`([^`]+)`/);
    if (first) {
      const tok = first[1].trim().toLowerCase();
      if (tok) exact.add(tok);
    }
  }
  return { exact };
}

// First-party shared packages (commonpod, commonpayment, commongenerator,
// commonspec, …) are governed by their own repos' vetting, so a git dep on our
// org auto-passes. BOTH spellings npm accepts must match: the URL forms
// (`git+https://github.com/yabroexperiments/x`, `git+ssh://git@github.com:…`)
// and the shorthand (`github:yabroexperiments/x#sha`). The shorthand was missed
// until 2026-12-19 and made gogolinesticker's CI demand a registry row for
// commonspec. Anchored so `yabroexperiments-evil/` and `notgithub:` do not pass.
export function isOwnOrgSpec(spec) {
  return /(github\.com[:/]|^github:)yabroexperiments\//.test(String(spec || ""));
}

// Returns a human-readable reason when registered, else null.
export function registeredAs(name, reg) {
  const n = String(name).toLowerCase();
  if (!n) return null;
  return reg.exact.has(n) ? "registry row" : null;
}

const [, , baseArg, headArg] = process.argv;
const HEAD = headArg || "HEAD";

function git(...args) {
  try {
    return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
}

function resolveBase(candidate) {
  if (candidate && !/^0+$/.test(candidate) && git("cat-file", "-e", `${candidate}^{commit}`) !== null) return candidate;
  if (git("cat-file", "-e", `${HEAD}^`) !== null) return `${HEAD}^`;
  return null;
}

// The imperative half lives in main() so the pure matchers above can be
// imported by the offline matrix without this file resolving a git base and
// calling process.exit — the matrix must exercise the code that SHIPS, never
// a hand-copied duplicate of it.
function main() {
  const BASE = resolveBase(baseArg);
  if (!BASE) {
    console.log("DEP-VET-GUARD: no diff base (initial commit?) — cannot diff; run /vet on the full manifest set manually.");
    process.exit(0);
  }

  const changed = (git("diff", "--name-only", BASE, HEAD) || "")
    .split("\n")
    .filter(Boolean)
    .filter((p) => !p.includes("node_modules/"))
    .filter((p) => /(^|\/)package\.json$|(^|\/)requirements[^/]*\.txt$|(^|\/)pyproject\.toml$/.test(p));

  if (changed.length === 0) {
    console.log("DEP-VET-GUARD: no dependency manifests changed. OK");
    process.exit(0);
  }

  const show = (ref, path) => git("show", `${ref}:${path}`); // null when absent at ref

  function npmDeps(jsonText) {
    const out = new Map(); // name -> spec
    if (!jsonText) return out;
    let j;
    try { j = JSON.parse(jsonText); } catch { return out; }
    for (const k of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      for (const [name, spec] of Object.entries(j[k] || {})) out.set(name, String(spec));
    }
    return out;
  }

  function pipDeps(text) {
    const out = new Set();
    if (!text) return out;
    for (let line of text.split("\n")) {
      line = line.trim();
      if (!line || line.startsWith("#") || line.startsWith("-")) continue;
      const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)/);
      if (m) out.add(m[1].toLowerCase());
    }
    return out;
  }

  function pyprojectNames(text) {
    const out = new Set();
    if (!text) return out;
    // crude: quoted requirement strings anywhere in the file
    for (const m of text.matchAll(/"([A-Za-z0-9][A-Za-z0-9._-]*)\s*[<>=!~[;"]/g)) out.add(m[1].toLowerCase());
    return out;
  }

  const added = []; // {name, spec, file}
  for (const f of changed) {
    const oldT = show(BASE, f);
    const newT = show(HEAD, f);
    if (!newT) continue; // deleted manifest = nothing added
    if (f.endsWith("package.json")) {
      const o = npmDeps(oldT), n = npmDeps(newT);
      for (const [name, spec] of n) if (!o.has(name)) added.push({ name, spec, file: f });
    } else if (/requirements[^/]*\.txt$/.test(f)) {
      const o = pipDeps(oldT), n = pipDeps(newT);
      for (const name of n) if (!o.has(name)) added.push({ name, spec: "", file: f });
    } else if (f.endsWith("pyproject.toml")) {
      const o = pyprojectNames(oldT), n = pyprojectNames(newT);
      for (const name of n) if (!o.has(name)) added.push({ name, spec: "", file: f });
    }
  }

  if (added.length === 0) {
    console.log("DEP-VET-GUARD: manifests changed but no dependency names added. OK");
    process.exit(0);
  }

  const registry = show(HEAD, "docs/vetted-external-code.md");
  const reg = registryIndex(registry);

  const violations = [];
  for (const a of added) {
    if (isOwnOrgSpec(a.spec)) {
      console.log(`DEP-VET-GUARD: allow ${a.name} (own-org git dep) [${a.file}]`);
      continue;
    }
    const how = registry ? registeredAs(a.name, reg) : null;
    if (how) {
      console.log(`DEP-VET-GUARD: allow ${a.name} (${how}) [${a.file}]`);
      continue;
    }
    violations.push(a);
  }

  if (violations.length) {
    console.error("");
    console.error("DEP-VET-GUARD: FAILED — dependency additions with no row in docs/vetted-external-code.md:");
    for (const v of violations) console.error(`  ✗ ${v.name}${v.spec ? " @ " + v.spec : ""}  (${v.file})`);
    console.error("");
    console.error(registry === null
      ? "This repo has NO docs/vetted-external-code.md at all — create it (ECVP Phase 4)."
      : "ECVP: every new dependency needs /vet + AC approval + a registry row IN THE SAME PUSH.");
    console.error("Spec: docs/external-code-vetting-protocol.md (Phase 2 item 6).");
    process.exit(1);
  }
  console.log("DEP-VET-GUARD: all dependency additions accounted for in the registry. OK");
}

const invokedDirectly =
  typeof process.argv[1] === "string" && /dep-vet-guard\.mjs$/.test(process.argv[1]);
if (invokedDirectly) main();
