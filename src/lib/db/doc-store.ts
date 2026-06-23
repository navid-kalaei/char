// Generic JSON-document store on Postgres — the data-access primitive for the
// app's per-user (and singleton) documents that were previously loose JSON files.
//
// Each table is `(<keyCol> TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at
// BIGINT)`. For per-user documents the key is the userId; for a singleton (e.g.
// admin settings) use a fixed key like "global". Tables are created lazily +
// idempotently (matching the analytics-events / billing/db convention).
//
// Repositories (lib/secrets, lib/settings, lib/personas, …) call these; nothing
// else touches SQL directly. Identifiers are validated (not user input) to keep
// the unavoidable dynamic table name injection-safe.

import { pgPool } from "../auth/db";

const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/;
function ident(name: string): string {
  if (!SAFE_IDENT.test(name)) throw new Error(`unsafe SQL identifier: ${name}`);
  return name;
}

const ensured = new Map<string, Promise<void>>();

/** Ensure a `(id TEXT PK, data JSONB, updated_at BIGINT)` doc table exists. */
export function ensureDocTable(table: string): Promise<void> {
  const t = ident(table);
  if (!ensured.has(t)) {
    const p = pgPool
      .query(
        `CREATE TABLE IF NOT EXISTS ${t} (
           id         TEXT   PRIMARY KEY,
           data       JSONB  NOT NULL,
           updated_at BIGINT NOT NULL
         )`
      )
      .then(() => undefined)
      .catch((err) => {
        ensured.delete(t); // allow retry on a transient failure
        throw err;
      });
    ensured.set(t, p);
  }
  return ensured.get(t)!;
}

/** Read a document by key, or null if absent. */
export async function readDoc<T>(table: string, key: string): Promise<T | null> {
  await ensureDocTable(table);
  const { rows } = await pgPool.query<{ data: T }>(
    `SELECT data FROM ${ident(table)} WHERE id = $1`,
    [key]
  );
  return rows[0]?.data ?? null;
}

/** Upsert a document by key. */
export async function writeDoc<T>(table: string, key: string, data: T): Promise<void> {
  await ensureDocTable(table);
  await pgPool.query(
    `INSERT INTO ${ident(table)} (id, data, updated_at) VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [key, JSON.stringify(data), Date.now()]
  );
}

/** Delete a document by key (no-op if absent). */
export async function deleteDoc(table: string, key: string): Promise<void> {
  await ensureDocTable(table);
  await pgPool.query(`DELETE FROM ${ident(table)} WHERE id = $1`, [key]);
}
