// Backfill on-disk avatar blobs into Postgres bytea (fragility audit #16).
//
//   npm run avatars:backfill
//
// Idempotent + safe to re-run: character avatars insert ON CONFLICT DO NOTHING
// (content-addressed), persona avatars only fill a NULL blob (the DB is
// authoritative post-cutover — a newer uploaded avatar is never reverted to the
// stale disk copy, so there is intentionally no destructive --force). Reads fall
// back to disk until the row exists, so this can run during a rolling deploy.
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { backfillAvatars } from "../src/lib/characters/avatar-backfill.ts";
import { pgPool } from "../src/lib/auth/db.ts";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m avatars:backfill — DATABASE_URL not set / .env not found");
    return;
  }
  const r = await backfillAvatars();
  console.log(
    `\x1b[32m✓\x1b[0m avatars:backfill — character: ${r.characterInserted} inserted, ` +
      `${r.characterSkipped} skipped; persona: ${r.personaUpdated} updated, ${r.personaSkipped} skipped.`,
  );
}

main()
  .catch((err) => {
    console.error("[avatars:backfill] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
