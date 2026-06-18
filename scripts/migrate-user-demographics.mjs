#!/usr/bin/env node
/**
 * Adds the self-collected demographic columns (birthdate, gender) to the Better
 * Auth `user` table. Idempotent — safe to run repeatedly. These back the
 * additionalFields declared in src/lib/auth/auth.ts; Better Auth's pg adapter
 * does not auto-create columns, so this must run once per environment.
 *
 *   node scripts/migrate-user-demographics.mjs
 */
import { Pool } from "pg";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Source your env first (e.g. .env.local).");
  process.exit(1);
}

const pool = new Pool({ connectionString: url });

try {
  await pool.query('ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "birthdate" text');
  await pool.query('ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "gender" text');
  const { rows } = await pool.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = 'user' AND column_name IN ('birthdate','gender')
     ORDER BY column_name`
  );
  console.log("OK — user table now has:", rows.map((r) => r.column_name).join(", "));
} catch (err) {
  console.error("Migration failed:", err.message);
  process.exit(1);
} finally {
  await pool.end();
}
