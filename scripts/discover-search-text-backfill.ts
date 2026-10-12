// Backfill `published_character.search_text` for rows published before
// migration 0101 (the Discover search haystack).
//
//   npm run discover:backfill-search-text
//
// Idempotent (only '' rows); also runs best-effort at boot (instrumentation.ts).
// Uses the SAME function as the publish path (`publishedSearchText`), so run it
// once after deploying 0101 if the boot pass was interrupted.
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { backfillSearchText } from "../src/lib/discover/search-text.ts";
import { pgPool } from "../src/lib/auth/db.ts";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m discover:backfill-search-text — DATABASE_URL not set / .env not found");
    return;
  }
  const r = await backfillSearchText();
  console.log(
    `\x1b[32m✓\x1b[0m discover:backfill-search-text — ${r.updated} indexed, ${r.unparseable} unparseable (left empty).`,
  );
}

main()
  .catch((err) => {
    console.error("[discover:backfill-search-text] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
