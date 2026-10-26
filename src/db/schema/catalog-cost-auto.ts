import { pgTable, uniqueIndex, uuid, text, jsonb, numeric, timestamp } from "drizzle-orm/pg-core";

// inference/cost-auto.ts — the market-tracking cost basis behind each managed
// backend's ESTIMATE (plan 2026-09-06 Phase 4; provider-selection.md §5). Under
// cost-plus the estimate exists to size holds and to bound the user's cost
// (max_price = estimate/MARGIN_TARGET × PRICE_CEILING_FACTOR), so it may follow
// the market — that is what makes "fail above the ceiling" rare instead of a
// self-inflicted outage when a stale YAML cost meets a dearer roster. Its OWN
// table, like host_quarantine: an operator `catalog:seed --force` must not
// clobber it, and the YAML `cost`/`price` stay the fallback + the floor of
// record. One row per (catalog model, backend model).
//
// Asymmetric by owner decision: a RISE applies immediately (availability); a
// FALL applies only after 7 consecutive days of a lower observation, and by at
// most 30 % per step (`pending_lower_since` is the clock).

export const catalogCostAuto = pgTable(
  "catalog_cost_auto",
  {
    id: uuid().primaryKey().notNull(),
    modelId: text("model_id").notNull(),
    backendModel: text("backend_model").notNull(),
    /** The APPLIED cost basis, USD per 1M tokens per leg — what the estimate is priced from. */
    costIn: numeric("cost_in", { precision: 12, scale: 6 }).notNull(),
    costOut: numeric("cost_out", { precision: 12, scale: 6 }).notNull(),
    /** The latest market observation (the per-leg max of the k cheapest eligible
     *  providers' undiscounted worst-slot rates), applied or not — so a reader sees what the sweep saw. */
    observedIn: numeric("observed_in", { precision: 12, scale: 6 }).notNull(),
    observedOut: numeric("observed_out", { precision: 12, scale: 6 }).notNull(),
    /** Which host set the observation, the eligible roster, k — the audit trail. */
    basis: jsonb().$type<Record<string, unknown>>().notNull(),
    /** When the applied cost last CHANGED. */
    appliedAt: timestamp("applied_at", { withTimezone: true, mode: "string" }).notNull(),
    /** When the observation first came in ≥ AUTO_COST_LOWER_PCT below the applied
     *  cost; null when the last observation was not lower. The 7-day clock. */
    pendingLowerSince: timestamp("pending_lower_since", { withTimezone: true, mode: "string" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("catalog_cost_auto_backend_uq").on(table.modelId, table.backendModel)],
);
