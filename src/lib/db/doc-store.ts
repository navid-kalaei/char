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

import type { PoolClient } from "pg";
import { pgPool } from "../auth/db";
import { parseOrThrow, type Schema } from "../validation";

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
        // The CHECK is a coarse DB-level backstop (the zod layer is the primary
        // guard); its name matches db/jsonb-checks.ts so the retrofit won't
        // double-add it on existing tables.
        `CREATE TABLE IF NOT EXISTS ${t} (
           id         TEXT   PRIMARY KEY,
           data       JSONB  NOT NULL CONSTRAINT ${t}_data_obj CHECK (jsonb_typeof(data) = 'object'),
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

/**
 * Read a document by key, or null if absent. When `schema` is given, the stored
 * value is validated; an invalid/legacy row logs and is treated as absent
 * (null) so the caller falls back to its default shape (fail-safe read).
 */
export async function readDoc<T>(
  table: string,
  key: string,
  schema?: Schema<T>
): Promise<T | null> {
  await ensureDocTable(table);
  const { rows } = await pgPool.query<{ data: unknown }>(
    `SELECT data FROM ${ident(table)} WHERE id = $1`,
    [key]
  );
  if (!rows[0]) return null;
  if (!schema) return rows[0].data as T;
  const result = schema.safeParse(rows[0].data);
  if (result.success) return result.data;
  console.warn(`[doc-store] ${table}:${key} failed validation on read; treating as absent`, result.error.issues);
  return null;
}

/** Upsert a document by key. When `schema` is given, the value is validated and
 *  a malformed write THROWS (never persisted). */
export async function writeDoc<T>(
  table: string,
  key: string,
  data: T,
  schema?: Schema<T>
): Promise<void> {
  await ensureDocTable(table);
  const validated = schema ? parseOrThrow(schema, data, `${table}:${key}`) : data;
  await pgPool.query(
    `INSERT INTO ${ident(table)} (id, data, updated_at) VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [key, JSON.stringify(validated), Date.now()]
  );
}

/** Delete a document by key (no-op if absent). */
export async function deleteDoc(table: string, key: string): Promise<void> {
  await ensureDocTable(table);
  await pgPool.query(`DELETE FROM ${ident(table)} WHERE id = $1`, [key]);
}

/**
 * Run `fn` inside a single transaction on a dedicated connection. Commits on
 * success, rolls back on throw, always releases the client. Mirrors the
 * BEGIN / COMMIT / ROLLBACK pattern in billing/wallet.ts.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pgPool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Atomic read-modify-write of one document, serialized across ALL instances.
 *
 * This replaces the in-process mutex the file-era stores used: a transaction-
 * scoped advisory lock keyed on (table, key) serializes concurrent mutators of
 * the same document, so two parallel requests can't each read the same snapshot
 * and have the later write clobber the earlier one (the classic lost update).
 * The advisory lock (not just `SELECT … FOR UPDATE`) is what also serializes the
 * create-create race, since FOR UPDATE locks nothing when the row doesn't exist
 * yet. The lock releases automatically at COMMIT/ROLLBACK.
 *
 * `mutator` receives the current document (or null if absent) and returns the
 * next one; it may be async but must not start its own DB transaction.
 */
export async function mutateDoc<T>(
  table: string,
  key: string,
  mutator: (current: T | null) => T | Promise<T>,
  schema?: Schema<T>
): Promise<T> {
  const t = ident(table);
  await ensureDocTable(t);
  return withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`${t}:${key}`]);
    const { rows } = await client.query<{ data: T }>(
      `SELECT data FROM ${t} WHERE id = $1`,
      [key]
    );
    const next = await mutator(rows[0]?.data ?? null);
    // The result is validated before it can be persisted (throws on malformed).
    const validated = schema ? parseOrThrow(schema, next, `${t}:${key}`) : next;
    await client.query(
      `INSERT INTO ${t} (id, data, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [key, JSON.stringify(validated), Date.now()]
    );
    return validated;
  });
}
