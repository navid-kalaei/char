// DB-level backstop for the JSONB columns (validation plan Z5). The app-side
// zod layer is the primary guard; these coarse CHECK constraints stop even
// manual SQL / a second writer from inserting structurally-wrong JSONB
// (e.g. a string where an object/array is expected). They are intentionally
// COARSE — structural type only — so they don't duplicate the fine-grained zod
// schemas (which would then need double-maintenance).
//
// pg_jsonschema isn't bundled in the pgvector image, so we use plain CHECKs.
// Fresh tables get the same CHECK inline in their CREATE TABLE; this function
// RETROFITS existing tables. Idempotent + safe to run repeatedly (skips missing
// tables and already-present constraints).

import { pgPool } from "../auth/db";

interface JsonbCheck {
  table: string;
  constraint: string;
  /** SQL boolean expression that must hold for the column. */
  expr: string;
}

// Keep these expressions IN SYNC with the inline CHECKs in each table's CREATE.
export const JSONB_CHECKS: JsonbCheck[] = [
  // doc-store tables — `data` is always a JSON object.
  { table: "user_settings", constraint: "user_settings_data_obj", expr: "jsonb_typeof(data) = 'object'" },
  { table: "app_settings", constraint: "app_settings_data_obj", expr: "jsonb_typeof(data) = 'object'" },
  { table: "char_health", constraint: "char_health_data_obj", expr: "jsonb_typeof(data) = 'object'" },
  { table: "deleted_account_audit", constraint: "deleted_account_audit_data_obj", expr: "jsonb_typeof(data) = 'object'" },
  // purpose-built columns.
  { table: "character_card", constraint: "character_card_card_obj", expr: "jsonb_typeof(card) = 'object'" },
  { table: "character_pointer", constraint: "character_pointer_tags_arr", expr: "tags_override IS NULL OR jsonb_typeof(tags_override) = 'array'" },
  { table: "analytics_event", constraint: "analytics_event_props_obj", expr: "props IS NULL OR jsonb_typeof(props) = 'object'" },
  { table: "wallet_ledger", constraint: "wallet_ledger_meta_obj", expr: "meta IS NULL OR jsonb_typeof(meta) = 'object'" },
];

/** Add every JSONB CHECK that isn't already present, skipping missing tables.
 *  Guards are evaluated in JS (parameterized) so the CHECK expression — which
 *  contains single-quoted literals like 'object' — goes into a plain ALTER and
 *  never needs to survive a nested EXECUTE string. table/constraint/expr are
 *  fixed constants (not user input), so direct interpolation is safe. */
export async function ensureJsonbConstraints(): Promise<void> {
  for (const c of JSONB_CHECKS) {
    const exists = await pgPool.query(`SELECT to_regclass($1) AS t`, [c.table]);
    if (!exists.rows[0]?.t) continue; // table not created yet
    const has = await pgPool.query(`SELECT 1 FROM pg_constraint WHERE conname = $1`, [c.constraint]);
    if (has.rows.length > 0) continue; // already present
    await pgPool.query(`ALTER TABLE ${c.table} ADD CONSTRAINT ${c.constraint} CHECK (${c.expr})`);
  }
}
