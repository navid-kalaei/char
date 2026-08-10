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

import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

interface MinimalPool {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/**
 * Delete all rows for the given test users across the app's tables — including
 * the side-effect tables (notifications, usage/analytics events, wallet rows,
 * rate hits, views, reactions) the old hand-rolled list missed. Delegates to
 * the ONE cleanup in scripts/lib/test-cleanup.mjs; keeps this signature so the
 * ~35 existing suites upgrade without an edit. `keepUsers` stays true here:
 * suites that manage their own `user` rows keep doing so.
 */
export async function wipeUsers(pool: MinimalPool, userIds: string[]): Promise<void> {
  await wipeTestFootprint(pool, { ids: userIds, keepUsers: true });
}
