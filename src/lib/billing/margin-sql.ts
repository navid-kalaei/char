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
// NOTE — meta.baseCostMicro is a CONVENTION, not a constraint. The five debit
// producers (chat-billing → settleTurn, chat-summarisation → debit,
// entity-extraction → debit, prompts/task-executor → settleTurn, and
// reconcileUnsettledReserves replaying the persisted settle_meta) each set it by
// hand; the DB check constraint only requires meta be a JSON object. IMAGE debits
// set it CONDITIONALLY — images/generate.ts spreads `baseCostMicro` only when the
// image model's `costMicroPerImage` is non-null, so a null config field silently
// drops that spend out of BOTH legs (consistently, but invisibly). That is the
// one product with no published price feed, so "images omit it" and "images set
// it" are equally misleading; see docs/operations/ai-spend-tracking.md and
// margin-integrity-plan.md R4. A future producer that omits it
// type-checks and inserts cleanly — margin stays coherent but that spend is
// silently invisible to margin analytics. Making it structurally required at the
// debit seam is a separate, open item.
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
 * what the wallet was charged came from a giveaway grant rather than cash (plan
 * R1). Stamped by applyLedger, read by the realized-margin sweep; ONE literal so
 * the writer and the aggregate cannot drift. Rows predating the stamp carry no
 * key and read as fully cash-funded, which the 1-/7-day windows age out. */
export const PROMO_FUNDED_KEY = "promoFundedMicro";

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
 * giveaway share of what the revenue leg counts. Reported, never enforced on:
 * the BLENDED ratio drives alerts (plan N3), because a promo-funded turn still
 * debits the wallet at the branded price, so blended is what detects a provider
 * reprice mid-campaign. Cash-funded margin = (revenue − this) / cost. */
export function promoFundedMicroSql(alias: LedgerAlias = ""): string {
  return `COALESCE( SUM((${alias}meta->>'${PROMO_FUNDED_KEY}')::bigint) FILTER (WHERE ${pricedDebitPredicateSql(alias)}), 0)`;
}

/** Gross margin = revenue − cost, over the SAME priced-debit subset (µUSD). */
export function marginMicroSql(alias: LedgerAlias = ""): string {
  return `${revenueMicroSql(alias)} - ${costMicroSql(alias)}`;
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
