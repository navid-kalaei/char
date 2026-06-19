// Adds user.chatCount / user.messageCount (denormalized chat stats for the admin
// users list) and backfills them from the on-disk chats. Idempotent — safe to
// re-run any time to repair drift.
//
//   node --import ./scripts/ts-register.mjs scripts/backfill-user-chat-stats.ts
//
// These columns are the source the admin reads/sorts/paginates by; the chat
// files stay the source of truth for content and are kept fresh on every write
// (scheduleStatsRefresh in lib/chats.ts). This backfill makes existing data
// correct immediately.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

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

const pg = await import("pg");
const { computeUserChatStats } = await import("../src/lib/chats.ts");

const pool = new pg.default.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  // 1) Schema: columns + sort indexes (idempotent).
  await pool.query(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "chatCount" integer NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "messageCount" integer NOT NULL DEFAULT 0`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "user_chatCount_idx" ON "user" ("chatCount")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "user_messageCount_idx" ON "user" ("messageCount")`);
  console.log("✓ columns + indexes ready");

  // 2) Backfill from disk. Walk the per-user data dirs; only rows that exist in
  //    the user table are updated (orphaned dirs no-op).
  const usersRoot = path.join(process.cwd(), "data", "users");
  let dirs: string[] = [];
  try {
    dirs = readdirSync(usersRoot);
  } catch {
    console.log("no data/users dir — nothing to backfill");
  }

  let updated = 0;
  for (const id of dirs) {
    let stats: { chatCount: number; messageCount: number };
    try {
      stats = await computeUserChatStats(id);
    } catch {
      continue; // non-user entry / bad id
    }
    const res = await pool.query(
      `UPDATE "user" SET "chatCount" = $2, "messageCount" = $3 WHERE "id" = $1`,
      [id, stats.chatCount, stats.messageCount]
    );
    if (res.rowCount && stats.chatCount > 0) {
      updated++;
      console.log(`  ${id}  chats=${stats.chatCount} messages=${stats.messageCount}`);
    }
  }
  console.log(`✓ backfilled ${updated} user(s) with chats`);
  await pool.end();
}

await main();
