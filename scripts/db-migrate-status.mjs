// Migration tracking visibility. Cross-references the drizzle journal
// (migrations/meta/_journal.json) against what's actually recorded as applied in
// drizzle.__drizzle_migrations, and prints applied / pending. Read-only.
//
//   npm run db:migrate:status
//
// Exits non-zero if there are pending (unapplied) migrations — so CI / a deploy
// gate can assert the DB is up to date before serving.

import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

function loadEnv() {
  if (process.env.DATABASE_URL) return;
  for (const f of [".env.local", ".env"]) {
    try {
      const m = readFileSync(f, "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
      if (m) { process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, ""); return; }
    } catch { /* next */ }
  }
}

const MIG_DIR = process.env.DRIZZLE_MIGRATIONS_DIR ?? "migrations";

async function main() {
  loadEnv();
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL not set");
    process.exit(2);
  }
  const journal = JSON.parse(readFileSync(path.join(MIG_DIR, "meta", "_journal.json"), "utf8"));
  const entries = journal.entries ?? [];

  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  let appliedAt = new Set();
  try {
    const { rows } = await pool.query("SELECT created_at FROM drizzle.__drizzle_migrations");
    appliedAt = new Set(rows.map((r) => String(r.created_at)));
  } catch {
    console.log("(no drizzle.__drizzle_migrations table yet — nothing applied)");
  }

  let pending = 0;
  console.log("\nMigration status (drizzle):");
  for (const e of entries) {
    const isApplied = appliedAt.has(String(e.when));
    if (!isApplied) pending++;
    console.log(`  ${isApplied ? "\x1b[32m✓ applied\x1b[0m" : "\x1b[33m• PENDING\x1b[0m"}  ${e.tag}`);
  }
  // Rows in the DB with no matching journal entry = drift (e.g. a rolled-back
  // migration that wasn't removed, or a foreign DB).
  const journalWhens = new Set(entries.map((e) => String(e.when)));
  const orphans = [...appliedAt].filter((a) => !journalWhens.has(a));
  if (orphans.length) console.log(`  \x1b[31m! ${orphans.length} applied row(s) with no journal entry (drift)\x1b[0m`);

  console.log(`\n${entries.length} migration(s), ${pending} pending.\n`);
  await pool.end();
  process.exit(pending > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
