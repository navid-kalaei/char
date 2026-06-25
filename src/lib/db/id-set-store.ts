// A per-user registry of unique ids, stored as a JUNCTION TABLE:
//   (user_id TEXT, item_id TEXT, added_at BIGINT, PRIMARY KEY (user_id, item_id))
// archive / trash / trust are all this exact shape, so they share one
// implementation. Membership is a real row, which is why this needs no advisory
// lock: add is an idempotent INSERT, remove is a DELETE — concurrent writers
// can't lose each other's ids (the lost-update class the old JSONB-array doc
// store had). An index on item_id gives the reverse lookup ("who has X").

import { sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is also loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import { db } from "../../db/index";

const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/;
function ident(name: string): string {
  if (!SAFE_IDENT.test(name)) throw new Error(`unsafe SQL identifier: ${name}`);
  return name;
}

// The id-set tables (character_archive, character_imported, chat_archive,
// chat_deleted) + their item_id indexes are owned by drizzle migrations
// (migrations/0000_baseline.sql) — declared in src/db/schema since the dynamic
// ${t} name can't be a Drizzle table; the boot-time migrator guarantees they
// exist.

export interface IdSetStore {
  readSet(userId: string): Promise<Set<string>>;
  has(userId: string, id: string): Promise<boolean>;
  add(userId: string, id: string): Promise<void>;
  remove(userId: string, id: string): Promise<void>;
}

export function idSetStore(table: string): IdSetStore {
  // Validate the (non-user-input) identifier once at construction; sql.identifier
  // then safely quotes it in every query below.
  const t = ident(table);
  return {
    async readSet(userId) {
      const { rows } = await db.execute<{ item_id: string }>(
        sql`SELECT item_id FROM ${sql.identifier(t)} WHERE user_id = ${userId}`
      );
      return new Set(rows.map((r) => r.item_id));
    },
    async has(userId, id) {
      const { rows } = await db.execute(
        sql`SELECT 1 FROM ${sql.identifier(t)} WHERE user_id = ${userId} AND item_id = ${id}`
      );
      return rows.length > 0;
    },
    async add(userId, id) {
      await db.execute(
        sql`INSERT INTO ${sql.identifier(t)} (user_id, item_id, added_at)
            VALUES (${userId}, ${id}, ${Date.now()})
            ON CONFLICT (user_id, item_id) DO NOTHING`
      );
    },
    async remove(userId, id) {
      await db.execute(
        sql`DELETE FROM ${sql.identifier(t)} WHERE user_id = ${userId} AND item_id = ${id}`
      );
    },
  };
}
