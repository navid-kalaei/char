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
  });

if (process.env.NODE_ENV !== "production") globalForPg.__charPgPool = pgPool;
