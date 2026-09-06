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
// Under CHAR_BILLING_MODE=fixed every function here is today's branded-price
// arithmetic, so the four charge sites and three hold sites call these
// unconditionally and the flag lives in billing-mode.ts alone.

import { billingMode } from "@/lib/billing/billing-mode";
import { COST_PLUS_COMMISSION_PERCENT, PRICE_CEILING_FACTOR } from "@/lib/billing/margin-policy";
import type { ChargeBasis } from "@/lib/billing/margin-sql";
import {
  type CatalogPrice,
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
 * The charge for a managed turn under the CURRENT billing mode. Every per-token
 * charge site (chat settle, task settle, summariser, extractor) calls this and
 * writes `basis` into the ledger meta (CHARGE_BASIS_KEY), so the realized-margin
 * sweep can judge cost-plus rows by the drift band. `model` and `scope` label
 * the two anomalies this raises:
 *   cost-plus-margin-no-provider-cost — the provider sent no cost; charged the estimate
 *   cost-plus-margin-clamped          — the ceiling bound (informational; see header)
 * Both scopes contain "margin" so report-error throttles them per MODEL.
 */
export function managedChargeMicro(input: ChargeInput & { model: string; scope: string }): Charge {
  if (billingMode() === "fixed")
    return { costMicro: quoteFromTokensPriceMicro(input.price, input.promptTokens, input.completionTokens).costMicro, basis: "fixed" };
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

/** The hold for a managed turn under the CURRENT billing mode: the padded
 *  branded reserve (fixed), or that widened to the ceiling (cost-plus). Used by
 *  the chat reserve, the credit gate and the task reserve — NOT by the studio
 *  free grant, which is money given, not a hold, and stays on the estimate. */
export function managedReserveMicro(price: CatalogPrice, promptTokens: number, maxCompletionTokens: number): number {
  return billingMode() === "cost_plus"
    ? reserveCeilingMicro(price, promptTokens, maxCompletionTokens)
    : reserveMicro(price, promptTokens, maxCompletionTokens);
}
