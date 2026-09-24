// Cost-plus billing — the ONE seam that turns a managed turn's provider cost
// into the user's charge, and sizes the hold that must cover it (owner decision
// 2026-09-06; docs/operations/price-drift.md §2, provider-selection.md §5).
//
//   charge  = min( providerCost × MARGIN_TARGET , estimate × PRICE_CEILING_FACTOR )
//   hold    = reserveMicro(estimate) × PRICE_CEILING_FACTOR
//
// The clamp and OpenRouter's `max_price` are the same number from two sides
// (routing-policy.ts derives max_price = estimate / MARGIN_TARGET × factor), so
// a host that passed the router can never make the charge exceed the ceiling —
// the clamp binding at settle is a SIGNAL (cache-write premiums, reasoning
// overage, a max_price not enforced), which is why it alerts, informationally.
//
// Unconditional since the 2026-09-06 cutover (the `CHAR_BILLING_MODE` rollout
// flag is gone): the four charge sites and three hold sites call these directly.

import { COST_PLUS_COMMISSION_PERCENT, PRICE_CEILING_FACTOR } from "@/lib/billing/margin-policy";
import type { ChargeBasis } from "@/lib/billing/margin-sql";
import {
  type CatalogPrice,
  MICRO_PER_USD,
  quoteFromProviderCostMicro,
  quoteFromTokensPriceMicro,
  quoteMaxFromPriceMicro,
  reserveMicro,
} from "@/lib/billing/usage-pricing";
import { alertPaymentAnomaly } from "@/lib/report-error";

export interface ChargeInput {
  /** The provider's own reported cost for the turn (OpenRouter `usage.cost`),
   *  null when it sent none. A `0` on a paid model is a glitch, not a free turn —
   *  treated like null. */
  providerCostUsd: number | null;
  /** The model's published estimate ($/M per leg) — the catalog `price`. */
  price: CatalogPrice;
  promptTokens: number;
  completionTokens: number;
}

export interface Charge {
  costMicro: number;
  basis: ChargeBasis;
}

/** The cost-plus charge, PURE. Exported for the pricing suite. */
export function costPlusChargeMicro(input: ChargeInput): Charge {
  const { providerCostUsd, price, promptTokens, completionTokens } = input;
  if (providerCostUsd == null || !(providerCostUsd > 0))
    return { costMicro: quoteFromTokensPriceMicro(price, promptTokens, completionTokens).costMicro, basis: "estimate" };
  const costPlus = quoteFromProviderCostMicro(providerCostUsd, COST_PLUS_COMMISSION_PERCENT).costMicro;
  // Round UP — the rounding error is our margin, not the user's (price-drift §5a).
  const ceiling = Math.ceil(quoteMaxFromPriceMicro(price, promptTokens, completionTokens).costMicro * PRICE_CEILING_FACTOR);
  return costPlus <= ceiling ? { costMicro: costPlus, basis: "provider_cost" } : { costMicro: ceiling, basis: "ceiling" };
}

/** The hold that covers a cost-plus charge: the estimate's padded reserve,
 *  widened to the ceiling. PURE. */
export function reserveCeilingMicro(price: CatalogPrice, promptTokens: number, maxCompletionTokens: number): number {
  return Math.ceil(reserveMicro(price, promptTokens, maxCompletionTokens) * PRICE_CEILING_FACTOR);
}

/**
 * The charge for a managed turn. Every per-token
 * charge site (chat settle, task settle, summariser, extractor) calls this and
 * writes `basis` into the ledger meta (CHARGE_BASIS_KEY), so the realized-margin
 * sweep can judge cost-plus rows by the drift band. `model` and `scope` label
 * the two anomalies this raises:
 *   cost-plus-margin-no-provider-cost — the provider sent no cost; charged the estimate
 *   cost-plus-margin-clamped          — the ceiling bound (informational; see header)
 * Both scopes contain "margin" so report-error throttles them per MODEL.
 */
export function managedChargeMicro(input: ChargeInput & { model: string; scope: string }): Charge {
  const charge = costPlusChargeMicro(input);
  if (charge.basis === "estimate") {
    alertPaymentAnomaly("cost-plus-margin-no-provider-cost", {
      model: input.model,
      scope: input.scope,
      providerCostUsd: input.providerCostUsd,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
      chargedMicro: charge.costMicro,
    });
  } else if (charge.basis === "ceiling") {
    alertPaymentAnomaly("cost-plus-margin-clamped", {
      model: input.model,
      scope: input.scope,
      providerCostUsd: input.providerCostUsd,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
      chargedMicro: charge.costMicro,
      uncappedMicro: quoteFromProviderCostMicro(input.providerCostUsd ?? 0, COST_PLUS_COMMISSION_PERCENT).costMicro,
    });
  }
  return charge;
}

/** The hold for a managed turn: the padded estimate widened to the ceiling.
 *  Used by the chat reserve, the credit gate and the task reserve — NOT by the
 *  studio free grant, which is money given, not a hold, and stays on the
 *  estimate (`reserveMicro`). */
export function managedReserveMicro(price: CatalogPrice, promptTokens: number, maxCompletionTokens: number): number {
  return reserveCeilingMicro(price, promptTokens, maxCompletionTokens);
}

/**
 * Cost-plus for a MULTI-CALL job held under one flat hold (the character build:
 * six stages + a portrait, whose per-leg token estimate does not exist up
 * front). Same rule, different ceiling:
 *
 *   charge = min( summedProviderCost × MARGIN_TARGET , capMicro )
 *
 * `capMicro` is the hold the user was quoted ("up to $X"), so the settle can
 * never exceed the reserve — `settleTurn` does NOT clamp (it debits and alerts
 * `settle-exceeds-reserve`), which is why the clamp lives here, in the seam,
 * and not at the call site. A summed cost that includes a price-table fallback
 * (`known: false`) is charged the same way but recorded as `estimate`, the
 * per-token seam's convention. Replaced the flat `CREATOR_BUILD_PRICE_MICRO`
 * on 2026-09-23: the flat price sat at 1.8× once prompts grew and OpenRouter's
 * latency-first routing landed builds on the pricier hosts.
 */
export interface CappedChargeInput {
  /** The job's summed provider cost so far (µUSD), price-table legs included. */
  providerCostMicro: number;
  /** False once any leg fell back to the price table. */
  known: boolean;
  /** The hold the user was quoted — the settle can never exceed it. */
  capMicro: number;
}

/** PURE — safe to call on every landed leg (the build re-anchors its settle
 *  inputs each time a section lands, so the crash reconciler charges cost-so-
 *  far × target, not first-section × target). Alerts belong to the settle. */
export function costPlusCappedMicro(input: CappedChargeInput): Charge {
  const { providerCostMicro, known, capMicro } = input;
  const costPlus = quoteFromProviderCostMicro(providerCostMicro / MICRO_PER_USD, COST_PLUS_COMMISSION_PERCENT).costMicro;
  if (costPlus > capMicro) return { costMicro: capMicro, basis: "ceiling" };
  return { costMicro: costPlus, basis: known ? "provider_cost" : "estimate" };
}

/** The settle-time twin of `managedChargeMicro` for a capped job: the same two
 *  anomalies, once per settle. */
export function managedCappedChargeMicro(input: CappedChargeInput & { model: string; scope: string }): Charge {
  const charge = costPlusCappedMicro(input);
  const { model, scope, providerCostMicro } = input;
  if (charge.basis === "ceiling") {
    alertPaymentAnomaly("cost-plus-margin-clamped", {
      model,
      scope,
      providerCostMicro,
      chargedMicro: charge.costMicro,
      uncappedMicro: quoteFromProviderCostMicro(providerCostMicro / MICRO_PER_USD, COST_PLUS_COMMISSION_PERCENT).costMicro,
    });
  } else if (charge.basis === "estimate") {
    alertPaymentAnomaly("cost-plus-margin-no-provider-cost", { model, scope, providerCostMicro, chargedMicro: charge.costMicro });
  }
  return charge;
}
