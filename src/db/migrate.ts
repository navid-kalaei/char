// Programmatic migrator. Applies the SQL files in ./migrations against the shared
// pool, serialized across processes by a Postgres advisory lock and memoized once
// per process (the same memoize-once pattern the former ensure* helpers used).
// Used two ways:
//   • imported by src/instrumentation.ts → runs once at server boot (dev + prod);
//   • run directly via `npm run db:migrate` (one-off container / local).
//
// Relative imports (not "@/…") so it resolves under the strip-only script loader.
// load-env MUST be first: it populates DATABASE_URL before ../lib/auth/db
// constructs the pg Pool from it (eager at import time).
import "./load-env";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PoolClient } from "pg";
import { db } from "./index";
import { pgPool } from "../lib/auth/db";

// Folder is resolved relative to the working directory: repo root in dev and for
// the CLI, and the standalone runner root in prod (the Dockerfile COPYs
// migrations/ there). Overridable for unusual layouts.
const MIGRATIONS_FOLDER = process.env.DRIZZLE_MIGRATIONS_DIR ?? "migrations";

// Arbitrary fixed key — any concurrent migrator (double boot / future fleet)
// blocks on the same lock so migrations apply exactly once, in order.
const ADVISORY_LOCK_KEY = 4915_2026;

let ran: Promise<void> | null = null;

/**
 * Tags of migrations not yet recorded as applied — computed the same way Drizzle
 * resumes: journal entries whose `when` exceeds the high-water-mark `created_at`
 * in drizzle.__drizzle_migrations. Best-effort, for logging only.
 */
async function pendingTags(client: PoolClient): Promise<string[]> {
  let watermark = -1;
  try {
    const { rows } = await client.query<{ created_at: string }>(
      "SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1"
    );
    if (rows[0]) watermark = Number(rows[0].created_at);
  } catch {
    /* tracking table not created yet → everything is pending */
  }
  try {
    const journal = JSON.parse(
      readFileSync(path.join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8")
    ) as { entries?: Array<{ when: number; tag: string }> };
    return (journal.entries ?? []).filter((e) => Number(e.when) > watermark).map((e) => e.tag);
  } catch {
    return [];
  }
}

/** Idempotent; memoised so concurrent callers in one process share one run. */
export function runMigrations(): Promise<void> {
  if (!ran) {
    ran = (async () => {
      const client = await pgPool.connect();
      try {
        await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCK_KEY]);
        // Audit log: surface exactly which migrations this run will apply BEFORE
        // it runs, so a failure (logged with the offending SQL) is pinned to a
        // known set, and a hung migration is identifiable. They apply in one
        // transaction (all-or-nothing).
        const pending = await pendingTags(client);
        if (pending.length === 0) {
          console.log("[db:migrate] schema up to date — no pending migrations");
        } else {
          console.log(`[db:migrate] applying ${pending.length} migration(s): ${pending.join(", ")}`);
        }
        await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
        if (pending.length > 0) console.log(`[db:migrate] applied: ${pending.join(", ")}`);
      } finally {
        await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_KEY]).catch(() => {});
        client.release();
      }
    })().catch((err) => {
      ran = null; // don't cache a failure — let the next caller retry
      throw err;
    });
  }
  return ran;
}

// When invoked directly (`npm run db:migrate`), run and exit. Imported use
// (instrumentation) just calls runMigrations() and keeps the pool alive.
const invokedDirectly =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  runMigrations()
    .then(() => {
      console.log("[db:migrate] migrations applied");
      return pgPool.end();
    })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[db:migrate] failed:", err);
      process.exit(1);
    });
}
