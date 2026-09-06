// Margin policy — the ONE statement of what margin we intend to run at, and of
// what price to set when it breaks (margin-integrity-plan.md P2).
//
// Before this module the "2× house rule" existed only in prose across three
// documents while every guard hard-coded break-even, so the policy and the
// guards could not be checked against each other. Everything that compares a
// margin — the realized-margin sweep, the catalog check's warn band — reads
// these constants; a bare `1.5` at a call site is the drift fragility guard 3
// exists to stop (pinned by margin-policy.test.ts).
//
// Pure module by design: NO db import (mirrors ./timing), so the strip-only
// script loader and vitest can both load it without Postgres.

import { MICRO_PER_USD, type CatalogPrice } from "@/lib/billing/usage-pricing";

/**
 * The house rule: sell at **3× MEASURED provider cost** (owner decision
 * 2026-08-16, raised from 2×). Also the reset point when repricing — we jump
 * back to target, we do not creep back to the warn band (price-drift.md §5a,
 * hysteresis).
 *
 * **This is THE knob.** Everything that prices or judges a margin derives from
 * it — `suggestedPriceMicro` below, the realized-margin sweep's remedy line,
 * `check-catalog.mjs --warn-below`, and the image catalog's ratio assertion.
 * To change the house margin, change this number and re-run:
 *
 *   npm run catalog:reprice -- data/char-models.staging.enc.yaml    # preview
 *   npm run catalog:reprice -- data/char-models.staging.enc.yaml --write
 *
 * Nothing re-prices itself at runtime: a quoted price must hold for the user
 * who was quoted it (price-drift.md §2), so repricing stays an operator action
 * against a number this file owns.
 */
export const MARGIN_TARGET = 3.0;

/** Below this, tell someone. NOT set at break-even on purpose (plan R5): Stripe
 * takes ~2.9% + 30¢, which is ≈4.4% of the $2 minimum top-up, so effective
 * break-even is ABOVE 1.0× and a floor of 1.0 would imply a safety that does
 * not exist.
 *
 * Held at **two thirds of MARGIN_TARGET** (2.0× against a 3× target, as 1.5×
 * was against 2×) so the early warning stays proportional: raising the target
 * without raising this would mean only hearing about drift after a third of the
 * intended margin was already gone. Kept a literal rather than a computed
 * `MARGIN_TARGET * 2/3` because it is a POLICY number an operator may want to
 * move independently — the ordering test in margin-policy.test.ts is what keeps
 * the two honest with each other. */
export const MARGIN_WARN = 2.0;

/** Below this we are selling under cost — unit COGS alone, before any fee. */
export const MARGIN_FLOOR = 1.0;

/**
 * The PRICE CEILING (owner decision 2026-09-06): a managed turn is served while
 * the provider's price is at most this × the catalog estimate's cost basis, and
 * the user is charged at most this × the estimate. Two derived numbers hang off
 * it and MUST agree, so both are computed from here and nowhere else:
 *
 *   OpenRouter `max_price` = (estimate / MARGIN_TARGET) × PRICE_CEILING_FACTOR
 *   ceiling charge         =  estimate × PRICE_CEILING_FACTOR
 *                          =  MARGIN_TARGET × max_price  (the identity margin-policy.test pins)
 *
 * so a host that passes `max_price` can never make the cost-plus charge exceed
 * the ceiling; the clamp binding at settle is a signal, not a rule. Deliberately
 * NOT derived from `MARGIN_WARN`: this bounds what a USER may be asked to pay
 * above the number they were shown, which is a trust decision, not a margin one.
 */
export const PRICE_CEILING_FACTOR = 1.5;

/**
 * Cost-plus billing (owner decision 2026-09-06): a managed turn is charged the
 * provider's OWN reported cost × MARGIN_TARGET, so the margin is exact on any
 * host. Expressed as the commission `quoteFromProviderCostMicro` already takes —
 * DERIVED from the target (fragility rule 3), never a second number.
 */
export const COST_PLUS_COMMISSION_PERCENT = (MARGIN_TARGET - 1) * 100;

/**
 * The realized-margin sweep's proof that cost-plus is working: a (product,
 * model) group whose debits are cost-plus must land within this band of
 * MARGIN_TARGET. Below it the ceiling clamp or the no-provider-cost fallback is
 * firing more than a rounding error's worth; above it the estimate fallback is
 * charging more than the market. Asymmetric because rounding UP is the only
 * expected drift direction.
 */
export const COST_PLUS_DRIFT_LOW = 0.2;
export const COST_PLUS_DRIFT_HIGH = 0.3;

/** Volume floor for ANY margin alert, applied to `max(revenue, cost)` over the
 * window being judged (plan R8 — a product selling below cost accrues revenue
 * slowly and LOSS quickly, so a revenue-only floor hides the worst mispricings
 * longest). $1 is a starting guess; tune from a month of real ledger data
 * (plan §6.1). Its purpose is principle 4: an alert that pages on three cheap
 * turns trains people to ignore the channel. */
export const MIN_ALERT_VOLUME_MICRO = 1_000_000;

/** Absolute daily platform-COGS alarm line (µUSD): the platform-cogs sweep
 * alerts when total provider spend over the trailing 24h crosses this.
 * ponytail: a constant you bump beats a trailing-median "normal" at today's
 * volume — re-adopt the median baseline (see platform-cogs-watch in git
 * history) when bumping this becomes a monthly chore. */
export const PLATFORM_COGS_DAILY_CAP_MICRO = 10_000_000;

/** Prices are quoted in tidy steps, never in fractions of a cent — a dime for
 * the $/M token rates the catalog carries. */
const PRICE_STEP_MICRO = 100_000;

/**
 * The repricing formula (price-drift.md §5a): `MARGIN_TARGET × list rate`,
 * rounded UP to a dime. Input is the pinned backend's UNDISCOUNTED list rate in
 * USD per 1M tokens for ONE leg; output is µUSD per 1M tokens for that leg.
 *
 * Three deliberate choices live in this one line. **List rate, not realized
 * discounted cost** — discounts are the single most volatile input (the
 * benchmark watched 47.1% → 0% mid-session) and a price has to hold for weeks,
 * so we price the stable worst case and let realized discounts accrue as
 * upside. **Round up, never to nearest** — the rounding error is our margin,
 * not the user's. **Hysteresis** (reprice only on a MARGIN_WARN breach, reset
 * to MARGIN_TARGET) lives at the call site; this function is the number, not
 * the trigger.
 *
 * Non-finite or non-positive input → 0, i.e. "no suggestion" — a free or
 * unknown backend must never produce a confident $0.00 price.
 */
export function suggestedPriceMicro(listRatePerMillionUsd: number): number {
  if (!Number.isFinite(listRatePerMillionUsd) || listRatePerMillionUsd <= 0) return 0;
  // Round to whole µUSD first: 2 × 1.19 × 1e6 lands at 2380000.0000000005 in
  // binary floating point, and ceil() would turn an exact $2.38 into $2.50.
  const targetMicro = Math.round(MARGIN_TARGET * listRatePerMillionUsd * MICRO_PER_USD);
  return Math.ceil(targetMicro / PRICE_STEP_MICRO) * PRICE_STEP_MICRO;
}

/** Both legs of a cost basis priced by `suggestedPriceMicro` — the ONE formula
 *  behind `catalog:reprice`'s suggestion and the market-tracking estimate
 *  (inference/cost-auto.ts), so an auto-priced model reads like a hand-priced one. */
export function estimatePriceFor(cost: CatalogPrice): CatalogPrice {
  return {
    inputPerMillion: suggestedPriceMicro(cost.inputPerMillion) / MICRO_PER_USD,
    outputPerMillion: suggestedPriceMicro(cost.outputPerMillion) / MICRO_PER_USD,
  };
}
