// Roll back the most-recently-applied Drizzle migration, atomically.
//
//   npm run db:rollback -- --yes              # revert the latest applied migration
//   npm run db:rollback -- --yes --steps=2    # revert the latest 2, newest first
//
// Drizzle is forward-only (no generated down-migrations), so each up migration is
// paired with a hand-written inverse in migrations/down/<idx>_<tag>.sql. This
// runner, for each step: opens a transaction, runs that down SQL, deletes the
// migration's row from drizzle.__drizzle_migrations, and commits — so the apply
// and the tracking update can't diverge. A later `db:migrate` re-applies it.
//
// Guards: refuses without --yes; refuses in production without --force-prod.
// Destructive — for real data recovery prefer a backup restore.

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
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const steps = Math.max(1, Number((args.find((a) => a.startsWith("--steps=")) ?? "").split("=")[1] || 1));

async function main() {
  loadEnv();
  if (!process.env.DATABASE_URL) { console.error("DATABASE_URL not set"); process.exit(2); }
  if (!has("--yes")) {
    console.error("Refusing to roll back without --yes. Usage: npm run db:rollback -- --yes [--steps=N]");
    process.exit(2);
  }
  if (process.env.NODE_ENV === "production" && !has("--force-prod")) {
    console.error("Refusing to roll back in production without --force-prod.");
    process.exit(2);
  }

  const journal = JSON.parse(readFileSync(path.join(MIG_DIR, "meta", "_journal.json"), "utf8"));
  const byWhen = new Map((journal.entries ?? []).map((e) => [String(e.when), e]));

  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    for (let i = 0; i < steps; i++) {
      const { rows } = await pool.query(
        "SELECT id, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC, id DESC LIMIT 1"
      );
      if (rows.length === 0) { console.log("Nothing left to roll back."); break; }
      const { id, created_at } = rows[0];
      const entry = byWhen.get(String(created_at));
      if (!entry) {
        console.error(`Applied migration (created_at=${created_at}, id=${id}) has no journal entry — refusing to guess its down. Resolve the drift manually.`);
        process.exit(1);
      }
      // The journal `tag` already includes the zero-padded index (e.g.
      // "0002_chilly_zeigeist"); down files are named to match it exactly.
      const tag = entry.tag;
      const file = path.join(MIG_DIR, "down", `${tag}.sql`);
      let downSql;
      try {
        downSql = readFileSync(file, "utf8");
      } catch {
        console.error(`No down migration found at ${file}. Write the inverse SQL before rolling back ${tag}.`);
        process.exit(1);
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(downSql);
        await client.query("DELETE FROM drizzle.__drizzle_migrations WHERE id = $1", [id]);
        await client.query("COMMIT");
        console.log(`\x1b[32m✓ rolled back\x1b[0m ${tag}`);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        console.error(`Failed rolling back ${tag} — transaction rolled back, nothing changed:`, err.message);
        process.exit(1);
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => { console.error(err); process.exit(2); });
