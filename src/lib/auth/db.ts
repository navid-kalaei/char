import { Pool } from "pg";

/**
 * A single shared Postgres pool. Next dev hot-reloads modules, which would
 * otherwise leak a new pool (and its connections) on every edit — so we stash
 * it on globalThis and reuse it across reloads, the same trick the chats lock
 * map relies on for single-process state.
 */
const globalForPg = globalThis as unknown as { __charPgPool?: Pool };

export const pgPool: Pool =
  globalForPg.__charPgPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    // Keep the pool small — this is a single-instance app, not a fleet.
    max: 10,
    // Fail fast on a dead/unreachable DB instead of hanging a request forever.
    connectionTimeoutMillis: 10_000,
    // Reap idle connections so a restarted/failed-over DB doesn't leave the pool
    // holding stale sockets.
    idleTimeoutMillis: 30_000,
    // NOTE: deliberately no pool-level statement_timeout — it would also apply to
    // the boot migrator, where a large migration must be allowed to run long. Add
    // runaway-query protection at the query layer or via the role's connection
    // string instead.
  });

if (process.env.NODE_ENV !== "production") globalForPg.__charPgPool = pgPool;
