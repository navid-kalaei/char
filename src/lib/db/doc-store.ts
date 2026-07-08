// Generic JSON-document store on Postgres — the data-access primitive for the
// app's per-user (and singleton) documents that were previously loose JSON files.
//
// Each table is `(<keyCol> TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at
// BIGINT)`. For per-user documents the key is the userId; for a singleton (e.g.
// admin settings) use a fixed key like "global". Tables are owned by drizzle
// migrations; the boot-time migrator guarantees they exist.
//
// Repositories (lib/secrets, lib/settings, lib/personas, …) call these; nothing
// else touches SQL directly. Identifiers are validated (not user input) to keep
// the unavoidable dynamic table name injection-safe.

import { sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import { db } from "../../db/index";
import { parseOrThrow, type Schema } from "../validation";

// Doc tables (user_settings, app_settings, char_health, deleted_account_audit)
// are owned by drizzle migrations (migrations/0000_baseline.sql) — declared in
// src/db/schema since the dynamic ${t} name can't be a Drizzle table; the
// boot-time migrator guarantees they exist. The dynamic table name is non-user
// input but still validated by ident() at every query site (injection safety).
const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/;
function ident(name: string): string {
  if (!SAFE_IDENT.test(name)) throw new Error(`unsafe SQL identifier: ${name}`);
  return name;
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
  const { rows } = await db.execute<{ data: unknown }>(
    sql`SELECT data FROM ${sql.identifier(ident(table))} WHERE id = ${key}`
  );
  if (!rows[0]) return null;
  if (!schema) return rows[0].data as T;
  const result = schema.safeParse(rows[0].data);
  if (result.success) return result.data;
  console.warn(`[doc-store] ${table}:${key} failed validation on read; treating as absent`, result.error.issues);
  return null;
}

/**
 * Cheap freshness probe: a document's `updated_at` (ms epoch) or null if absent.
 * Used by short-TTL cross-instance caches (e.g. the managed catalog, item #17) to
 * decide whether to re-read the full JSONB each tick without pulling the whole
 * row. `updated_at` is a bigint; pg returns it as a string, coerced to number
 * (values fit in 2^53).
 */
export async function readDocVersion(table: string, key: string): Promise<number | null> {
  const { rows } = await db.execute<{ updated_at: string | number }>(
    sql`SELECT updated_at FROM ${sql.identifier(ident(table))} WHERE id = ${key}`
  );
  return rows[0] ? Number(rows[0].updated_at) : null;
}

/** Upsert a document by key. When `schema` is given, the value is validated and
 *  a malformed write THROWS (never persisted).
 *
 *  ⚠️ COMPUTE-AND-REPLACE ONLY (audit #18): this is a blind last-write-wins upsert
 *  with no version/CAS guard — two concurrent writers each clobber the other. Use
 *  it only when the caller already holds the complete next document. For any
 *  read-modify-write (read current → mutate → write), use `mutateDoc` below, which
 *  serializes across instances with a transaction-scoped advisory lock. */
export async function writeDoc<T>(
  table: string,
  key: string,
  data: T,
  schema?: Schema<T>
): Promise<void> {
  const validated = schema ? parseOrThrow(schema, data, `${table}:${key}`) : data;
  await db.execute(
    sql`INSERT INTO ${sql.identifier(ident(table))} (id, data, updated_at)
        VALUES (${key}, ${JSON.stringify(validated)}, ${Date.now()})
        ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`
  );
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
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${t}:${key}`}, 0))`);
    const { rows } = await tx.execute<{ data: T }>(
      sql`SELECT data FROM ${sql.identifier(t)} WHERE id = ${key}`
    );
    const next = await mutator(rows[0]?.data ?? null);
    // The result is validated before it can be persisted (throws on malformed).
    const validated = schema ? parseOrThrow(schema, next, `${t}:${key}`) : next;
    await tx.execute(
      sql`INSERT INTO ${sql.identifier(t)} (id, data, updated_at)
          VALUES (${key}, ${JSON.stringify(validated)}, ${Date.now()})
          ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`
    );
    return validated;
  });
}
