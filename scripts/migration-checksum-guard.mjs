// Drift guard for applied migrations. `docs/operations/db-migrations.md` lists this
// as a known hole: "No checksum validation of applied migrations — an edit to an
// already-applied migration won't be caught. Enforced by discipline." Discipline
// then failed exactly once, predictably: 0024 was edited in place after it had run.
//
//   npm run test:migration-checksums          # verify
//   npm run test:migration-checksums -- --update   # record new/changed files
//
// ponytail: repo-side hashes only. Recording what each DATABASE actually applied
// would mean a checksum column in drizzle's tracking table (upstream's call) or a
// boot-time comparison; the lockfile catches the case that actually happened.
//
// WHAT IT CAN AND CANNOT SEE: a repo-side checksum cannot know which databases have
// applied what. It detects that a RECORDED migration's bytes changed — and since a
// migration gets recorded when it is added, any later edit trips the guard. That
// converts a silent divergence between the file and every database that already ran
// it into a loud failure, which is the whole ask.
//
// Editing a recorded migration is occasionally legitimate (never merged, never run
// anywhere but one dev box). The workflow is then deliberate rather than accidental:
// re-run with --update and say so in the commit message.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const MIGRATIONS = path.join(ROOT, "migrations");
// Beside the .sql files, NOT in migrations/meta/ — that directory belongs to
// drizzle-kit, which parses every JSON in it as a snapshot. A stray file there makes
// `drizzle-kit check` fail with "data is malformed" (learned the hard way).
const LOCKFILE = path.join(MIGRATIONS, "checksums.json");
const UPDATE = process.argv.includes("--update");

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

const files = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const current = {};
for (const f of files) current[f] = sha(readFileSync(path.join(MIGRATIONS, f)));

let recorded = {};
try {
  recorded = JSON.parse(readFileSync(LOCKFILE, "utf8"));
} catch {
  if (!UPDATE) {
    console.log(`  \x1b[31m✗\x1b[0m no ${path.relative(ROOT, LOCKFILE)} — run with --update to create it`);
    process.exitCode = 1;
  }
}

const changed = [];
const added = [];
const removed = [];
for (const [f, hash] of Object.entries(current)) {
  if (!(f in recorded)) added.push(f);
  else if (recorded[f] !== hash) changed.push(f);
}
for (const f of Object.keys(recorded)) if (!(f in current)) removed.push(f);

if (UPDATE) {
  writeFileSync(LOCKFILE, `${JSON.stringify(current, null, 2)}\n`);
  const n = added.length + changed.length + removed.length;
  console.log(
    `  recorded ${files.length} migration checksum(s)` +
      (n ? ` (${added.length} new, ${changed.length} changed, ${removed.length} removed)` : " (no change)")
  );
  process.exit(0);
}

let fail = 0;
for (const f of changed) {
  fail++;
  console.log(
    `  \x1b[31m✗ ${f} CHANGED after being recorded\x1b[0m — every database that already applied it is now out of sync with this file.`
  );
  console.log(
    `      Fix forward with a NEW migration. Only if it truly never ran anywhere: --update, and say so in the commit.`
  );
}
for (const f of added) {
  fail++;
  console.log(`  \x1b[31m✗ ${f} is not recorded\x1b[0m — run: npm run test:migration-checksums -- --update`);
}
for (const f of removed) {
  fail++;
  console.log(`  \x1b[31m✗ ${f} was recorded but is gone\x1b[0m — deleting an applied migration breaks replay.`);
}
if (fail === 0) console.log(`  \x1b[32m✓\x1b[0m ${files.length} migrations unchanged since they were recorded`);

console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${files.length - fail} passed, ${fail} failed\x1b[0m`);
if (fail > 0) process.exitCode = 1;
