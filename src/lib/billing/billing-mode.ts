// The managed-inference BILLING MODE — the rollout flag for cost-plus billing
// (owner decision 2026-09-06; docs/operations/price-drift.md §2). Read in ONE
// place so the charge and the hold cannot disagree about the mode:
//
//   fixed      charge = the catalog's branded price × tokens (today's behaviour)
//   cost_plus  charge = the provider's reported cost × MARGIN_TARGET, clamped at
//              PRICE_CEILING_FACTOR × the estimate; holds cover the ceiling
//
// Deleted at cutover (plan Phase 5), after seven quiet days of the realized-
// margin sweep's drift band on production.

export const BILLING_MODES = ["fixed", "cost_plus"] as const;
export type BillingMode = (typeof BILLING_MODES)[number];

let warnedGarbage = false;

/** `CHAR_BILLING_MODE` → the mode. Unset/blank/"fixed" → fixed; "cost_plus" →
 *  cost-plus; anything else → fixed with ONE warning (a typo must not silently
 *  flip billing, in either direction — fixed is the conservative side). */
export function billingMode(): BillingMode {
  const raw = (process.env.CHAR_BILLING_MODE ?? "").trim().toLowerCase();
  if (raw === "cost_plus") return "cost_plus";
  if (raw !== "" && raw !== "fixed" && !warnedGarbage) {
    warnedGarbage = true;
    console.warn(`[billing] CHAR_BILLING_MODE="${raw}" is not one of ${BILLING_MODES.join("|")} — running FIXED`);
  }
  return "fixed";
}
