// Adds user.tokensSent / user.tokensReceived (denormalized lifetime token totals
// for the admin users list) and backfills them from usage_event. Idempotent —
// re-run any time to repair drift against the usage log.
//
//   node scripts/backfill-user-token-totals.mjs
//
// usage_event stays the per-inference source of truth; these two columns are a
// running total kept fresh incrementally by recordUsage (lib/usage-log.ts).
// "Sent" = prompt_tokens (input), "received" = completion_tokens (output).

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
  await pool.query(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "tokensSent" bigint NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "tokensReceived" bigint NOT NULL DEFAULT 0`);
  // Expression index supports sorting by total tokens (sent + received).
  await pool.query(
    `CREATE INDEX IF NOT EXISTS "user_tokensTotal_idx" ON "user" (("tokensSent" + "tokensReceived"))`
  );
  console.log("✓ columns + index ready");

  // usage_event is created lazily on first write; it may not exist yet.
  const { rows: exists } = await pool.query(
    `SELECT to_regclass('public.usage_event') IS NOT NULL AS present`
  );
  if (!exists[0]?.present) {
    console.log("usage_event table not present yet — nothing to backfill (all totals 0).");
  } else {
    const res = await pool.query(
      `UPDATE "user" u SET
         "tokensSent" = coalesce(agg.sent, 0),
         "tokensReceived" = coalesce(agg.recv, 0)
       FROM (
         SELECT user_id, sum(prompt_tokens) AS sent, sum(completion_tokens) AS recv
         FROM usage_event GROUP BY user_id
       ) agg
       WHERE u.id = agg.user_id`
    );
    console.log(`✓ backfilled token totals for ${res.rowCount} user(s)`);
  }
} catch (err) {
  console.error("migration failed:", err.message);
  process.exit(1);
} finally {
  await pool.end();
}
