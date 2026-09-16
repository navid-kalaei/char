// Backfill `character_card.body_hash` for rows written before migration 0089.
//
//   npm run cards:backfill-body-hash
//
// Idempotent (only NULL rows, bounded batches); also runs best-effort at boot
// (instrumentation.ts). The publish duplicate gate reads this column, so run it
// once after deploying 0089 if the boot pass was interrupted.
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { backfillBodyHashes } from "../src/lib/characters/body-hash-backfill.ts";
import { pgPool } from "../src/lib/auth/db.ts";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m cards:backfill-body-hash — DATABASE_URL not set / .env not found");
    return;
  }
  const r = await backfillBodyHashes();
  console.log(
    `\x1b[32m✓\x1b[0m cards:backfill-body-hash — ${r.updated} hashed, ${r.unparseable} unparseable (left NULL).`,
  );
}

main()
  .catch((err) => {
    console.error("[cards:backfill-body-hash] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
