// Seed the managed-inference catalog into Postgres from the YAML seed file
// (item #17 — Postgres is the source of truth; the YAML is seed-only).
//
//   npm run catalog:seed            (absent-only: no-op if the DB doc exists)
//   npm run catalog:seed -- --force (RE-IMPORT: overwrite the DB doc from YAML)
//
// Absent-only is what boot runs automatically; the explicit --force is how an
// operator pushes hand-edits to data/char-models.yaml into the DB after the
// initial seed (edits made in the admin UI live in the DB and are NOT written
// back to the YAML). Needs DATABASE_URL (.env.local / .env) + a reachable DB, and
// CHAR_SECRETS_KEY or BETTER_AUTH_SECRET to encrypt the credentials block.
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { seedCatalogIfAbsent, reimportCatalogFromFile } from "../src/lib/billing/char-catalog.ts";
import { pgPool } from "../src/lib/auth/db.ts";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m catalog:seed — DATABASE_URL not set / .env not found");
    return;
  }
  const force = process.argv.includes("--force");
  if (force) {
    const r = await reimportCatalogFromFile();
    console.log(
      r.imported
        ? "\x1b[32m✓\x1b[0m catalog:seed --force — DB catalog OVERWRITTEN from YAML seed file."
        : `\x1b[33m⊘\x1b[0m catalog:seed --force — nothing imported (${r.reason}).`
    );
    // A force-seed clobbers ADMIN state (the YAML has no idea what an admin
    // changed since). Re-run the margin sweep right now rather than waiting up
    // to a day for the daily tick, so a newly-seeded mispricing alerts today.
    if (r.imported) {
      const { runRealizedMarginSweep } = await import("../src/lib/billing/realized-margin-watch.ts");
      const sweep = await runRealizedMarginSweep();
      console.log(`  margin sweep after seed: ${sweep.groups} group(s), ${sweep.risks.length} below policy.`);
    }
  } else {
    const r = await seedCatalogIfAbsent();
    console.log(
      r.seeded
        ? "\x1b[32m✓\x1b[0m catalog:seed — seeded DB catalog from YAML seed file."
        : `\x1b[33m⊘\x1b[0m catalog:seed — no change (${r.reason}). Use --force to overwrite from YAML.`
    );
  }
}

main()
  .catch((err) => {
    console.error("[catalog:seed] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
