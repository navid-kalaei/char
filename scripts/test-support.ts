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

// Doc-store tables keyed by `id` = userId.
const ID_COL_TABLES = ["user_settings"];
// Normalized tables keyed by a `user_id` column. lorebook deletes cascade to
// lorebook_entry/lorebook_character; persona is deleted before persona_pref so
// its FK SET NULL fires harmlessly.
const USER_ID_COL_TABLES = [
  "user_secret",
  "character_pointer",
  // Before its subjects (character_lineage / persona), whose FKs would cascade
  // it anyway — explicit keeps the wipe honest if a constraint ever changes.
  "generated_image",
  "character_lineage",
  // Before `chat`: the FK cascade would take these anyway, but being explicit keeps
  // the wipe honest if the constraint ever changes.
  "chat_memory_job",
  "chat",
  "chat_active",
  "character_archive",
  "chat_archive",
  "chat_deleted",
  "character_imported",
  "persona_pref",
  "persona",
  "lorebook",
];

interface MinimalPool {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** Delete all rows for the given user ids across the app's per-user tables. */
export async function wipeUsers(pool: MinimalPool, userIds: string[]): Promise<void> {
  // Lineage history is keyed by lineage_id; clear it before its lineages go.
  await pool
    .query(
      `DELETE FROM character_lineage_history WHERE lineage_id IN
         (SELECT id FROM character_lineage WHERE user_id = ANY($1))`,
      [userIds]
    )
    .catch(() => {});
  for (const t of ID_COL_TABLES) {
    await pool.query(`DELETE FROM ${t} WHERE id = ANY($1)`, [userIds]).catch(() => {});
  }
  for (const t of USER_ID_COL_TABLES) {
    await pool.query(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [userIds]).catch(() => {});
  }
  // publish_map → published_character is keyed by the source user id. Its
  // version rows (slice 5a) hold an FK to it, so they go FIRST — otherwise the
  // parent delete raises a foreign-key violation and the whole wipe aborts.
  await pool
    .query(
      `DELETE FROM published_character_version WHERE public_id IN
         (SELECT public_id FROM published_character WHERE source_user_id = ANY($1))`,
      [userIds],
    )
    .catch(() => {});
  await pool
    .query(`DELETE FROM published_character WHERE source_user_id = ANY($1)`, [userIds])
    .catch(() => {});
}
