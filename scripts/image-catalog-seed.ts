// Seed the image-generation catalog into Postgres from data/image-models.yaml
// (community slice 2b — the char catalog:seed pattern; image-generator.md §2).
//
//   npm run image-catalog:seed            (absent-only: no-op if the DB doc exists)
//   npm run image-catalog:seed -- --force (RE-IMPORT: overwrite the DB doc from YAML)
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { seedImageCatalogIfAbsent, reimportImageCatalogFromFile } from "../src/lib/images/image-catalog.ts";
import { pgPool } from "../src/lib/auth/db.ts";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m image-catalog:seed — DATABASE_URL not set / .env not found");
    return;
  }
  const force = process.argv.includes("--force");
  if (force) {
    const r = await reimportImageCatalogFromFile();
    console.log(
      r.imported
        ? "\x1b[32m✓\x1b[0m image-catalog:seed --force — DB image catalog OVERWRITTEN from YAML seed file."
        : `\x1b[33m⊘\x1b[0m image-catalog:seed --force — nothing imported (${r.reason}).`
    );
  } else {
    const r = await seedImageCatalogIfAbsent();
    console.log(
      r.seeded
        ? "\x1b[32m✓\x1b[0m image-catalog:seed — seeded DB image catalog from YAML seed file."
        : `\x1b[33m⊘\x1b[0m image-catalog:seed — no change (${r.reason}). Use --force to overwrite from YAML.`
    );
  }
}

main()
  .catch((err) => {
    console.error("[image-catalog:seed] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
