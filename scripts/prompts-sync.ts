// Sync the managed prompt store to the CODE seeds (the prompt "migration"
// mechanism — docs/architecture/prompts.md §sync). Postgres is the source of
// truth; TASK_DEFS is the versioned seed. Boot runs the same sync automatically
// on every environment; this CLI is the operator's visibility/rehearsal tool.
//
//   npm run prompts:sync              apply: seed fresh tasks, propagate code
//                                     template changes, HOLD admin-edited tasks
//   npm run prompts:sync -- --dry-run report what WOULD happen, write nothing
//
// Idempotent and safe to run any number of times: an admin-authored active
// version is never clobbered — the code seed lands as an inactive draft and the
// task is reported "held" for a decision in /admin/prompts.
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { syncPrompts } from "../src/lib/prompts/prompt-store.ts";
import { pgPool } from "../src/lib/auth/db.ts";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m prompts:sync — DATABASE_URL not set / .env not found");
    return;
  }
  const dryRun = process.argv.includes("--dry-run");
  const r = await syncPrompts(undefined, { dryRun });
  const verb = dryRun ? "would " : "";

  for (const t of r.seeded) console.log(`\x1b[32m✓\x1b[0m ${t} — ${verb}seed v1 (fresh task)`);
  for (const t of r.synced) console.log(`\x1b[32m✓\x1b[0m ${t} — ${verb}sync active version to the code seed`);
  for (const h of r.held)
    console.log(
      `\x1b[33m⚠\x1b[0m ${h.task} — HELD: active version is admin-authored; code seed ${verb}stay${dryRun ? "" : "s"} as draft v${h.draftVersion} (decide in /admin/prompts)`,
    );
  for (const e of r.errors) console.log(`\x1b[31m✗\x1b[0m ${e.task} — sync FAILED: ${e.error instanceof Error ? e.error.message : String(e.error)}`);
  for (const t of r.unknownTasks) console.log(`\x1b[33m⚠\x1b[0m unknown task in DB: ${t}`);
  for (const t of r.missingActive) console.log(`\x1b[31m✗\x1b[0m ${t} — NO active version`);

  const touched = r.seeded.length + r.synced.length + r.held.length;
  if (touched === 0) console.log("\x1b[32m✓\x1b[0m all tasks match the code seeds — nothing to do.");
  if (r.missingActive.length > 0 || r.errors.length > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error("[prompts:sync] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
