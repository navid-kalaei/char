// A per-user registry of unique ids, stored as a JUNCTION TABLE:
//   (user_id TEXT, item_id TEXT, added_at BIGINT, PRIMARY KEY (user_id, item_id))
// archive / trash / trust are all this exact shape, so they share one
// implementation. Membership is a real row, which is why this needs no advisory
// lock: add is an idempotent INSERT, remove is a DELETE — concurrent writers
// can't lose each other's ids (the lost-update class the old JSONB-array doc
// store had). An index on item_id gives the reverse lookup ("who has X").

import { pgPool } from "../auth/db";

const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/;
function ident(name: string): string {
  if (!SAFE_IDENT.test(name)) throw new Error(`unsafe SQL identifier: ${name}`);
  return name;
}

const ensured = new Map<string, Promise<void>>();
function ensureTable(table: string): Promise<void> {
  const t = ident(table);
  if (!ensured.has(t)) {
    const p = pgPool
      .query(
        `CREATE TABLE IF NOT EXISTS ${t} (
           user_id  TEXT   NOT NULL,
           item_id  TEXT   NOT NULL,
           added_at BIGINT NOT NULL,
           PRIMARY KEY (user_id, item_id)
         )`
      )
      .then(() => pgPool.query(`CREATE INDEX IF NOT EXISTS ${t}_item_idx ON ${t} (item_id)`))
      .then(() => undefined)
      .catch((err) => {
        ensured.delete(t); // allow retry on a transient failure
        throw err;
      });
    ensured.set(t, p);
  }
  return ensured.get(t)!;
}

export interface IdSetStore {
  readSet(userId: string): Promise<Set<string>>;
  has(userId: string, id: string): Promise<boolean>;
  add(userId: string, id: string): Promise<void>;
  remove(userId: string, id: string): Promise<void>;
}

export function idSetStore(table: string): IdSetStore {
  return {
    async readSet(userId) {
      await ensureTable(table);
      const { rows } = await pgPool.query<{ item_id: string }>(
        `SELECT item_id FROM ${ident(table)} WHERE user_id = $1`,
        [userId]
      );
      return new Set(rows.map((r) => r.item_id));
    },
    async has(userId, id) {
      await ensureTable(table);
      const { rows } = await pgPool.query(
        `SELECT 1 FROM ${ident(table)} WHERE user_id = $1 AND item_id = $2`,
        [userId, id]
      );
      return rows.length > 0;
    },
    async add(userId, id) {
      await ensureTable(table);
      await pgPool.query(
        `INSERT INTO ${ident(table)} (user_id, item_id, added_at) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, item_id) DO NOTHING`,
        [userId, id, Date.now()]
      );
    },
    async remove(userId, id) {
      await ensureTable(table);
      await pgPool.query(`DELETE FROM ${ident(table)} WHERE user_id = $1 AND item_id = $2`, [
        userId,
        id,
      ]);
    },
  };
}
