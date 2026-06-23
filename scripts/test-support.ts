// Shared helpers for the Postgres-backed integration tests.
//
// Call ensureDatabaseUrl() at the TOP of a test (before importing anything that
// pulls in pgPool) so the pool gets a connection string. wipeUsers() clears all
// per-user rows for the given test users across the app's tables.

import { readFileSync } from "fs";

/** Load DATABASE_URL from .env.local if not already in the environment. */
export function ensureDatabaseUrl(): void {
  if (process.env.DATABASE_URL) return;
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, "");
  } catch {
    /* no .env.local */
  }
}

// Tables keyed by the user id, by their key column.
const ID_COL_TABLES = [
  "user_settings",
  "user_personas",
  "user_lorebooks",
  "user_archived_characters",
  "user_archived_chats",
  "user_deleted_chats",
  "user_imported_characters",
  "publish_map",
];
const USER_ID_COL_TABLES = ["user_secret", "character_pointer", "chat"];

interface MinimalPool {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** Delete all rows for the given user ids across the app's per-user tables. */
export async function wipeUsers(pool: MinimalPool, userIds: string[]): Promise<void> {
  for (const t of ID_COL_TABLES) {
    await pool.query(`DELETE FROM ${t} WHERE id = ANY($1)`, [userIds]).catch(() => {});
  }
  for (const t of USER_ID_COL_TABLES) {
    await pool.query(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [userIds]).catch(() => {});
  }
}
