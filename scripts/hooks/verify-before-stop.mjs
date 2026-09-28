// Claude Code Stop hook: don't hand work back that fails the cheap gates.
//
// Runs `npm run lint` plus the fast static guards (route-guard, client-cleanup,
// migration-checksums, visual-crawl-guard) when there is uncommitted work under a
// code directory (src/, scripts/, migrations/, tests/, and the root configs). Exit 2
// feeds the failures back to the model instead of ending the turn.
//
// Three things keep it from being annoying:
//  1. NOTHING DIRTY, NOTHING TO DO — a pure conversation turn skips instantly.
//  2. NO RE-RUN ON UNCHANGED WORK — the hash of the working diff from the last
//     passing run is cached, so stopping repeatedly without editing is free.
//  3. NEVER BLOCKS TWICE — `stop_hook_active` means we already blocked once this
//     turn; report and let the turn end rather than looping forever on something
//     the model may be unable to fix.
//
// ponytail: runs the WHOLE lint (~16s cold), not just the changed files, because
// eslint's startup dominates anyway (4.3s for a single file) and the diff-hash cache
// makes the repeat case free. Switch to per-file lint if a big refactor makes the
// full run slow enough to notice.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

// tests/ holds the visual specs and their Playwright config
// (tests/visual/playwright.config.ts); `playwright.config` also covers a
// root-level one. tsconfig.scripts.json + tsconfig.lint.json are what put
// scripts/ and tests/ inside the typecheck and lint nets.
const CODE_DIRS = [
  "src/",
  "scripts/",
  "migrations/",
  "tests/",
  "playwright.config",
  "eslint.config.mjs",
  "package.json",
  "tsconfig.json",
  "tsconfig.scripts.json",
  "tsconfig.lint.json",
];
const CHECKS = [
  ["lint", ["run", "lint"]],
  ["route-guard", ["run", "test:route-guard"]],
  ["client-cleanup", ["run", "test:client-cleanup"]],
  ["migration-checksums", ["run", "test:migration-checksums"]],
  // A new src/app page must get a crawl row or an exclusion in the same change.
  ["visual-crawl-guard", ["run", "test:visual-crawl-guard"]],
];

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
}

let payload = {};
try {
  payload = JSON.parse(readFileSync(0, "utf8") || "{}");
} catch {
  /* no payload is fine */
}
// Already blocked once this turn — say nothing, let the turn end.
if (payload.stop_hook_active) process.exit(0);

let root;
try {
  root = sh("git", ["rev-parse", "--show-toplevel"]).trim();
} catch {
  process.exit(0); // not a git repo
}
process.chdir(root);

let status;
try {
  status = sh("git", ["status", "--porcelain"]);
} catch {
  process.exit(0);
}
const dirty = status
  .split("\n")
  .map((l) => l.slice(3).trim())
  .filter((p) => p && CODE_DIRS.some((d) => p.startsWith(d)));
if (dirty.length === 0) process.exit(0);

// Skip when the working tree is byte-identical to the last run that passed.
const diff = (() => {
  try {
    return sh("git", ["diff", "HEAD"]) + status;
  } catch {
    return status;
  }
})();
const fingerprint = createHash("sha256").update(diff).digest("hex");
const cacheDir = path.join(os.tmpdir(), "claude-verify-hook");
const cacheFile = path.join(cacheDir, `${createHash("sha256").update(root).digest("hex").slice(0, 16)}.txt`);
try {
  if (readFileSync(cacheFile, "utf8").trim() === fingerprint) process.exit(0);
} catch {
  /* no cache yet */
}

const failures = [];
for (const [name, args] of CHECKS) {
  try {
    sh("npm", args);
  } catch (err) {
    const out = `${err.stdout ?? ""}${err.stderr ?? ""}`.trim();
    failures.push(`### ${name} failed\n${out.split("\n").slice(-40).join("\n")}`);
  }
}

if (failures.length === 0) {
  try {
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(cacheFile, fingerprint);
  } catch {
    /* cache is an optimization, not a requirement */
  }
  process.exit(0);
}

process.stderr.write(
  `Uncommitted code changes do not pass the project's own gates. Fix these before finishing:\n\n${failures.join("\n\n")}\n`
);
process.exit(2);
