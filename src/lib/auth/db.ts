import { Pool } from "pg";

/**
 * A single shared Postgres pool. Next dev hot-reloads modules, which would
 * otherwise leak a new pool (and its connections) on every edit — so we stash
 * it on globalThis and reuse it across reloads, the same trick the chats lock
 * map relies on for single-process state.
 */
const globalForPg = globalThis as unknown as { __charPgPool?: Pool };

function createPool(): Pool {
  const pool = new Pool({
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
  // An IDLE client whose socket dies (DB restart, a Colima port-forward stall)
  // makes pg-pool EMIT 'error'. With no listener Node throws it as an uncaught
  // exception, and Sentry's fatal handler then process.exit()s — which is how a
  // 10 s connect timeout in a background tick took the whole dev server down
  // (the "mutex lock failed" abort is just native threads dying mid-exit).
  // pg-pool has already evicted the client; the next checkout reconnects. So:
  // log, report, never throw. Attached HERE, not at module level, so a hot
  // reload reusing the global pool doesn't stack a listener per edit.
  pool.on("error", (err) => {
    console.error("[pg] idle client error (pool recovers on next checkout):", err);
    void import("@/lib/report-error").then(({ reportError }) => reportError("pg-pool", err));
  });
  // A CHECKED-OUT client has NO error listener at all: pg-pool removes its idle
  // listener on acquire and attaches nothing in its place, and pg's Client
  // `emit('error')`s on every socket death — even mid-query (the query rejects
  // AND the client emits). So a long-held client (withFleetLock, db.transaction)
  // whose socket dies during a port-forward stall is an uncaughtException →
  // Sentry's fatal handler → process.exit. That is the 2026-10-16 10:49 crash,
  // with the pool-level listener above already in place. 'connect' fires once
  // per NEW physical client, so this listener lives for the client's life and
  // covers both states; pg-pool still evicts the client on release.
  pool.on("connect", (client) => {
    client.on("error", (err) => {
      console.error("[pg] client error (query already rejected; client evicted on release):", err);
    });
  });
  return pool;
}

export const pgPool: Pool = globalForPg.__charPgPool ?? createPool();

if (process.env.NODE_ENV !== "production") globalForPg.__charPgPool = pgPool;
