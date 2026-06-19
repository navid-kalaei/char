// Adds the user.lastActiveAt column used by admin presence ("online now").
// Idempotent — safe to re-run. Reads DATABASE_URL from env or .env.local.
//
//   node scripts/add-last-active-column.mjs
//
// The column is managed entirely via pgPool (lib/presence.ts writes it,
// the admin page reads it); it is deliberately NOT declared in Better Auth's
// additionalFields, so it never touches the auth read/write path.

import { readFileSync } from "node:fs";
import pg from "pg";

if (!process.env.DATABASE_URL) {
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, "");
  } catch {
    /* ignore */
  }
}

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL not set (and no .env.local). Aborting.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  await pool.query(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "lastActiveAt" timestamptz`);
  // Index supports the "online now" count/filter (WHERE lastActiveAt > now()-5m).
  await pool.query(
    `CREATE INDEX IF NOT EXISTS "user_lastActiveAt_idx" ON "user" ("lastActiveAt")`
  );
  console.log('✓ user."lastActiveAt" column + index ready');
} catch (err) {
  console.error("migration failed:", err.message);
  process.exit(1);
} finally {
  await pool.end();
}
