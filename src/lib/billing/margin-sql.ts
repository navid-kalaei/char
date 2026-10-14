// Margin SQL — the SINGLE definition of "revenue / cost / margin over PRICED
// debit rows", the expression every money dashboard in wallet-analytics.ts sums.
// It was hand-copied at four call sites (per-user leaderboard, platform totals,
// daily series, top-models/top-characters breakdowns) and had already drifted:
// the breakdown's revenue leg summed ALL debits while its cost leg summed only
// rows carrying meta.baseCostMicro, so per-model margin was a subtraction over
// two different subsets. Dormant (every debit producer sets baseCostMicro today)
// but a live trap. One definition here = the four sites cannot disagree again.
//
// The subset: `kind = 'debit' AND meta ? 'baseCostMicro'` — an inference debit
// whose provider COGS we recorded. Revenue is what the user was charged (ledger
// amounts are negative for debits, hence the leading `-`); cost is that recorded
// COGS; margin is the difference over the SAME rows.
//
// Who writes the key: `DebitCogs` in ./wallet — the REQUIRED union every debit
// entry point takes (plan P3). A producer cannot stay silent about its COGS, so
// this predicate's subset is now a type-enforced property, not a convention.
//
// Also home to the real-money top-up source list (topupsMicroSql), derived from
// the payment-provider registry — same one-definition discipline.
//
// Pure module by design: NO db import (mirrors ./timing). The fragments are 100%
// internal literal text — no user input ever reaches them — so wallet-analytics
// splices them into its sql`` templates with sql.raw(). Bound params (the meta
// key of a breakdown) stay bound params.

import { PAYMENT_PROVIDER_IDS } from "@/lib/billing/payment-providers";

/** Table alias prefix for the wallet_ledger columns: "" (unaliased FROM) or "l." (joined). */
export type LedgerAlias = "" | "l.";

/** The meta key holding provider COGS (µUSD) on an inference debit row. Exported
 * so the runtime negative-margin guard (wallet.ts applyLedger) reads the SAME key
 * these aggregates filter on — one literal, no drift. */
export const BASE_COST_KEY = "baseCostMicro";

/** The meta key holding the promo-funded portion (µUSD) of a debit — how much of
 * what the wallet was charged came from a giveaway grant rather than cash.
 * Stamped by applyLedger (wallet.ts) from consumePromoRemaining's return value,
 * by a same-transaction UPDATE of the row just inserted; absent = 0 = all cash.
 * Rows from before PROMO_FUNDED_STAMP_SINCE carry no stamp (it ran only
 * 2026-08-16→17, was removed, then restored) and so read as cash — a historic
 * overstatement of cash revenue. ONE literal so the writer and the aggregates
 * cannot drift. */
export const PROMO_FUNDED_KEY = "promoFundedMicro";
/** The day the stamp was restored — the admin dashboard's caveat names it. */
export const PROMO_FUNDED_STAMP_SINCE = "2026-10-14";

/** The meta key marking that `baseCostMicro` is a substring-table ESTIMATE
 * rather than a provider-reported/operator-declared figure. Written in exactly
 * ONE place (`DebitCogs` → `cogsMeta` in ./wallet) and read here-adjacent by the
 * realized-margin sweep and the negative-margin alert — one literal, no drift. */
export const BASE_COST_ESTIMATED_KEY = "baseCostEstimated";

/** The meta key naming HOW a per-token managed debit was priced (cost-plus,
 * 2026-09-06). Written by `managedChargeMicro` (cost-plus.ts) at the four charge
 * sites; read by the realized-margin sweep to know which groups the drift band
 * applies to — one literal, no drift. */
export const CHARGE_BASIS_KEY = "chargeBasis";

/** Every value `chargeBasis` may hold — the ONE list the type, the SQL filter
 * and the ledger writer derive from (fragility rule 5).
 *   fixed          the branded price × tokens (rows from before the 2026-09-06 cost-plus cutover)
 *   provider_cost  provider-reported cost × MARGIN_TARGET (cost-plus, the normal case)
 *   ceiling        cost-plus, clamped at PRICE_CEILING_FACTOR × the estimate
 *   estimate       cost-plus, but the provider reported no cost → the estimate */
export const CHARGE_BASES = ["fixed", "provider_cost", "ceiling", "estimate"] as const;
export type ChargeBasis = (typeof CHARGE_BASES)[number];
/** The bases that mean "this row was priced cost-plus off a real provider cost". */
export const COST_PLUS_CHARGE_BASES: readonly ChargeBasis[] = ["provider_cost", "ceiling"];

/** How many of a group's priced debits were cost-plus — the drift band applies
 * only once (nearly) all of them are. Splices literals from the closed list. */
export function costPlusDebitsSql(alias: LedgerAlias = ""): string {
  const list = COST_PLUS_CHARGE_BASES.map((b) => `'${b}'`).join(", ");
  return `COUNT(*) FILTER (WHERE ${pricedDebitPredicateSql(alias)} AND ${alias}meta->>'${CHARGE_BASIS_KEY}' IN (${list}))`;
}

/**
 * The row subset all four money aggregates share: an inference debit that
 * recorded its provider cost. Both the revenue and the cost leg MUST filter on
 * this same predicate, or margin subtracts across mismatched subsets.
 */
export function pricedDebitPredicateSql(alias: LedgerAlias = ""): string {
  return `${alias}kind = 'debit' AND ${alias}meta ? '${BASE_COST_KEY}'`;
}

/** Revenue charged to users over the priced-debit subset (µUSD, positive). */
export function revenueMicroSql(alias: LedgerAlias = ""): string {
  return `COALESCE(-SUM(${alias}amount_micro) FILTER (WHERE ${pricedDebitPredicateSql(alias)}), 0)`;
}

/** Provider COGS over the priced-debit subset (µUSD, positive). */
export function costMicroSql(alias: LedgerAlias = ""): string {
  return `COALESCE( SUM((${alias}meta->>'${BASE_COST_KEY}')::bigint) FILTER (WHERE ${pricedDebitPredicateSql(alias)}), 0)`;
}

/** Promo-funded revenue over the priced-debit subset (µUSD, positive) — the
 * giveaway share of what the revenue leg counts. Same predicate as revenue and
 * cost, so `revenue − this` is cash revenue over the SAME rows. */
export function promoFundedMicroSql(alias: LedgerAlias = ""): string {
  return `COALESCE( SUM((${alias}meta->>'${PROMO_FUNDED_KEY}')::bigint) FILTER (WHERE ${pricedDebitPredicateSql(alias)}), 0)`;
}

/** CASH margin = (revenue − promo-funded) − cost, over the SAME priced-debit
 * subset (µUSD). A promo-funded turn has real provider cost and zero cash, so it
 * shows as negative margin. Dashboards only (wallet-analytics); the realized-
 * margin sweep compares charge vs cost per row and stays on the blended legs. */
export function marginMicroSql(alias: LedgerAlias = ""): string {
  return `${revenueMicroSql(alias)} - ${promoFundedMicroSql(alias)} - ${costMicroSql(alias)}`;
}

/** The provider-source tuple, e.g. `('stripe')` — derived from the ONE registry.
 * Registry ids are compile-time literals shape-guarded by
 * payment-providers.test.ts (/^[a-z][a-z0-9_]*$/), so splicing via sql.raw
 * stays injection-safe. Consumed by topupsMicroSql below and by
 * payment-watch's clawback-rate sweep. */
export function providerSourcesSql(): string {
  return `(${PAYMENT_PROVIDER_IDS.map((id) => `'${id}'`).join(",")})`;
}

/**
 * Real-money top-ups: positive ledger rows whose source is a payment provider
 * (µUSD). The IN-list derives from the ONE provider registry — adding a rail
 * updates every top-up aggregate at once (this used to be a hand-maintained
 * `IN ('stripe','paypal')` literal at four call sites).
 */
export function topupsMicroSql(alias: LedgerAlias = ""): string {
  return `COALESCE( SUM(${alias}amount_micro) FILTER (WHERE ${alias}amount_micro > 0 AND ${alias}source IN ${providerSourcesSql()}), 0)`;
}

/** The ledger source for ALL promo money movement (grants, expiry reversals,
 * bonus clawbacks — distinguished by sign + meta.kind). MUST never be a payment
 * provider id: promo credits are giveaways, not real money in, and sharing a
 * provider's (source, ref_id) idempotency namespace could suppress a real
 * credit. Pinned by payment-providers.test.ts. */
export const PROMO_SOURCE = "promo";

/** Promo µUSD granted: positive promo-source rows (code grants + top-up bonuses). */
export function promoGrantedMicroSql(alias: LedgerAlias = ""): string {
  return `COALESCE( SUM(${alias}amount_micro) FILTER (WHERE ${alias}amount_micro > 0 AND ${alias}source = '${PROMO_SOURCE}'), 0)`;
}

/** Promo µUSD reversed: negative promo-source rows (expiry sweeps + bonus
 * clawbacks, µUSD positive). Granted − reversed = net promo liability issued —
 * kept separate from margin because promo-funded spend is a giveaway, not cash. */
export function promoReversedMicroSql(alias: LedgerAlias = ""): string {
  return `COALESCE(-SUM(${alias}amount_micro) FILTER (WHERE ${alias}amount_micro < 0 AND ${alias}source = '${PROMO_SOURCE}'), 0)`;
}
