#!/usr/bin/env node
// Offline must-BLOCK / must-PASS matrix for scripts/dep-vet-guard.mjs.
//
// Doctrine: never trust a detector you have not fed known-bad input. Every case
// below is ALSO run against the OLD whole-file substring matcher this guard used
// until 2026-11-29, and the run FAILS if the old matcher does not visibly get the
// `openai` case wrong — because a matrix that passes on both implementations is
// measuring nothing. It imports the real guard's exported matchers, never a copy.
//
// Usage: node scripts/test-dep-vet-guard-offline.mjs
import { registryIndex, registeredAs } from "./dep-vet-guard.mjs";

// The old implementation, kept ONLY as the falsifier.
const oldMatcher = (name, md) => String(md || "").toLowerCase().includes(String(name).toLowerCase());

const REGISTRY = [
  "| Date | Artifact | Source | Pinned version/SHA | Tier | Scanners run | Verdict | Conditions / notes |",
  "|---|---|---|---|---|---|---|---|",
  "| 2026-09-04 | `@anthropic-ai/sdk` v0.123.0 (npm) — Anthropic Messages API client | https://x | `^0.123.0` | T1 | audit | 🟡 | its `fetch` carries the same live-guard chokepoint as the OpenAI client |",
  "| 2026-11-28 | `opencc-js` v1.4.0 (npm) — OpenCC Simplified converter | https://x | `1.4.0` | T1 | audit | 🟢 | applied to zh-Hant output only |",
  "| 2026-09-14 | `@types/express` v4.17.21 (npm, devDependency) — type stubs | https://x | `4.17.21` | T1 | none | ⚪ | stubs for express; ships to no runtime |",
  "| 2026-09-14 | `@playwright/test` v1.56.1 (npm) — runner; the browser tier resolves `playwright-core` and reads `package.json` | https://x | `1.56.1` | T1 | read | 🟢 | nightly only |",
  "| 2026-10-11 | LINE LIFF SDK v2.31.1 | https://x | Pinned URL + SRI | T1 | read | 🟡 | CDN script, not an npm dep here |",
].join("\n");

// Same registry, plus a row of openai's own — proves the fix does not over-block.
const REGISTRY_WITH_OPENAI = REGISTRY + "\n| 2026-11-29 | `openai` v4.104.0 (npm) — OpenAI client | https://x | `4.104.0` | T1 | none | ⚪ | recorded, not examined |";

const cases = [
  // [name, registry, mustBeRegistered, why]
  ["openai",             REGISTRY, false, "THE BUG: only a prose mention in another row's Conditions column"],
  ["express",            REGISTRY, false, "a `@types/express` row must not vouch for express itself"],
  ["sdk",                REGISTRY, false, "a substring of @anthropic-ai/sdk is not a registration"],
  ["anthropic",          REGISTRY, false, "a substring of the org scope is not a registration"],
  ["evil-pkg",           REGISTRY, false, "control: something genuinely absent must be blocked"],
  ["openai-edge",        REGISTRY_WITH_OPENAI, false, "a longer name must not match the `openai` row"],
  ["@anthropic-ai/sdk",  REGISTRY, true,  "has its own row"],
  ["opencc-js",          REGISTRY, true,  "has its own row"],
  ["OpenCC-JS",          REGISTRY, true,  "matching is case-insensitive"],
  ["@types/express",     REGISTRY, true,  "has its own row"],
  ["liff",               REGISTRY, false, "the LIFF row names no backticked package — a real npm dep needs a proper row"],
  ["sdk",                REGISTRY, false, "must not match the words \"LINE LIFF SDK\" in another row's Artifact cell"],
  ["playwright-core",    REGISTRY, false, "FIRST-TOKEN RULE: backticked prose in another row is not a registration"],
  ["package.json",       REGISTRY, false, "FIRST-TOKEN RULE: a backticked filename must never register anything"],
  ["@playwright/test",   REGISTRY, true,  "the row's own first token still registers"],
  ["openai",             REGISTRY_WITH_OPENAI, true, "passes once it has a row of its own"],
];

let fails = 0;
let oldDisagreed = 0;
console.log("dep-vet-guard matrix — NEW matcher (artifact column) vs OLD (whole-file substring)\n");
for (const [name, md, want, why] of cases) {
  const got = registeredAs(name, registryIndex(md)) !== null;
  const old = oldMatcher(name, md);
  const ok = got === want;
  if (!ok) fails++;
  if (old !== want) oldDisagreed++;
  const flag = ok ? "ok  " : "FAIL";
  const oldNote = old === want ? "old:ok" : "old:WRONG";
  console.log(
    `  ${flag} ${name.padEnd(20)} want=${String(want).padEnd(5)} new=${String(got).padEnd(5)} ${oldNote.padEnd(10)} ${why}`
  );
}

// The falsifier: if the old matcher got everything right, this matrix proves nothing.
console.log("");
if (oldDisagreed === 0) {
  console.error("MATRIX INVALID: the OLD matcher passed every case, so these cases cannot");
  console.error("distinguish the implementations. Add a case that exercises the real defect.");
  process.exit(2);
}
console.log(`falsifier: the OLD matcher got ${oldDisagreed} of ${cases.length} case(s) wrong — the cases discriminate.`);

if (fails) {
  console.error(`\ndep-vet-guard matrix: FAILED — ${fails} of ${cases.length} case(s) wrong.`);
  process.exit(1);
}
console.log(`dep-vet-guard matrix: all ${cases.length} case(s) correct. OK`);
