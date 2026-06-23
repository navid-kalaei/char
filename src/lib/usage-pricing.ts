// Per-model price table for the usage/audit log. Costs are estimates: provider
// pricing isn't part of the connection contract, so this is a curated table the
// operator can extend. The figure is computed AT WRITE TIME and stored on the
// usage row, so historical rows stay stable even if this table later changes.
//
// Prices are USD per 1,000,000 tokens. Models are matched by substring on the
// lowercased id, longest key first — that absorbs provider prefixes
// (OpenRouter's "anthropic/claude-3-5-sonnet", "openai/gpt-4o-mini") and Azure
// deployment mangling without an entry per variant. Unknown models fall back to
// a conservative rate and are flagged (`priceKnown: false`) so the UI can mark
// the cost as a rough estimate rather than a quote.

interface Price {
  /** USD per 1M input (prompt) tokens. */
  input: number;
  /** USD per 1M output (completion) tokens. */
  output: number;
}

// Keyed by the most specific recognisable fragment of a model id. Covers the
// families surfaced in lib/providers.ts `suggestedModels`. Figures are public
// list prices at time of writing — directional, not contractual.
const PRICES: Record<string, Price> = {
  // OpenAI
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4o": { input: 2.5, output: 10 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  "gpt-4.1-nano": { input: 0.1, output: 0.4 },
  "gpt-4.1": { input: 2, output: 8 },
  "o4-mini": { input: 1.1, output: 4.4 },
  "o3-mini": { input: 1.1, output: 4.4 },
  o3: { input: 2, output: 8 },

  // Anthropic (also matches openrouter "anthropic/claude-*")
  "claude-3-5-haiku": { input: 0.8, output: 4 },
  "claude-3-5-sonnet": { input: 3, output: 15 },
  "claude-3-7-sonnet": { input: 3, output: 15 },
  "claude-haiku": { input: 0.8, output: 4 },
  "claude-sonnet": { input: 3, output: 15 },
  "claude-opus": { input: 15, output: 75 },

  // Google Gemini
  "gemini-2.5-pro": { input: 1.25, output: 10 },
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.0-flash": { input: 0.1, output: 0.4 },

  // DeepSeek
  "deepseek-reasoner": { input: 0.55, output: 2.19 },
  "deepseek-chat": { input: 0.27, output: 1.1 },

  // xAI Grok
  "grok-4": { input: 3, output: 15 },
  "grok-3-mini": { input: 0.3, output: 0.5 },
  "grok-3": { input: 3, output: 15 },

  // Mistral
  "mistral-large": { input: 2, output: 6 },
  "mistral-small": { input: 0.2, output: 0.6 },

  // Open-weight families (rough OpenRouter midpoints)
  "llama-3.1-8b": { input: 0.05, output: 0.08 },
  "llama-3.1-70b": { input: 0.35, output: 0.4 },
  "command-r-plus": { input: 2.5, output: 10 },
  "command-r": { input: 0.15, output: 0.6 },
};

// Conservative fallback so unknown models still log a non-zero, directionally
// useful number rather than silently recording $0.
const UNKNOWN: Price = { input: 0.5, output: 1.5 };

function priceFor(model: string): { price: Price; matched: boolean } {
  const m = model.toLowerCase();
  // Longest key first so "claude-3-5-sonnet" wins over "claude-sonnet".
  const keys = Object.keys(PRICES).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    if (m.includes(k)) return { price: PRICES[k], matched: true };
  }
  return { price: UNKNOWN, matched: false };
}

/**
 * Estimated USD cost for a single inference call. `priceKnown` is false when the
 * conservative UNKNOWN fallback was used (model not in the table) — surface that
 * so the cost reads as a rough estimate rather than a quote.
 */
export function estimateCost(
  model: string,
  promptTokens: number,
  completionTokens: number
): { costUsd: number; priceKnown: boolean } {
  const { price, matched } = priceFor(model);
  const costUsd =
    (Math.max(0, promptTokens) / 1_000_000) * price.input +
    (Math.max(0, completionTokens) / 1_000_000) * price.output;
  return { costUsd, priceKnown: matched };
}

// ===========================================================================
// Wallet money math — the SINGLE home of the commission multiplier.
//
// Everything the prepaid wallet debits/reserves flows through the three quote*
// functions below. They are the ONLY place `(1 + commission)` is ever applied —
// no caller multiplies commission itself. Callers pass `commissionPercent`
// (read from admin settings, lib/settings.readAdminSettings) so these stay pure
// and unit-testable. Money is returned in integer MICRO-USD (µUSD, 1e-6 USD):
// integer arithmetic keeps the ledger-sum invariant exact (no float drift), and
// 6 decimals is fine-grained enough for sub-cent per-token costs.
// ===========================================================================

/** Integer micro-USD per whole USD. $1.00 = 1_000_000 µUSD; $10.00 = 10_000_000. */
export const MICRO_PER_USD = 1_000_000;

/**
 * Effective completion-token cap for a turn. A user's `connection.maxTokens` has
 * no hard upper bound, so an absurd value (e.g. 1e6) would inflate the pre-flight
 * reserve and produce an invalid provider `max_tokens`. Completion can't sanely
 * exceed the whole context budget, so we clamp to `maxContextTokens` — the
 * existing admin-tunable knob (operators raise it for high-context models, so
 * there's no single hardcoded limit and nothing per-model to maintain). This is
 * NOT the over-spend defense (the reserve gate is) — it only bounds the
 * pathological case. Returns the raw value when no context budget is configured.
 */
export function effectiveMaxCompletion(
  connectionMaxTokens: number,
  maxContextTokens: number
): number {
  const requested = Math.max(1, Math.floor(connectionMaxTokens || 1));
  if (!maxContextTokens || maxContextTokens <= 0) return requested;
  return Math.min(requested, Math.floor(maxContextTokens));
}

/** Apply the global commission to a base USD figure. The one multiplier. */
function withCommission(baseUsd: number, commissionPercent: number): number {
  const pct = Math.max(0, Number(commissionPercent) || 0);
  return baseUsd * (1 + pct / 100);
}

/** Round to nearest µUSD, ties away from zero (costs are ≥ 0 → Math.round). */
function toMicro(usd: number): number {
  return Math.round(Math.max(0, usd) * MICRO_PER_USD);
}

/** Round UP to the next µUSD — used for reserve ceilings so we never under-hold. */
function toMicroCeil(usd: number): number {
  return Math.ceil(Math.max(0, usd) * MICRO_PER_USD);
}

/**
 * Pre-flight reserve estimate (µUSD), rounded UP. The MAXIMUM a turn could cost:
 * prompt tokens at the input rate + the full completion cap at the output rate,
 * plus commission. `priceKnown` is false for unknown models (UNKNOWN fallback) —
 * the gate must refuse rather than guess for sources that won't report cost.
 */
export function quoteMaxMicro(
  model: string,
  promptTokens: number,
  maxCompletionTokens: number,
  commissionPercent: number
): { costMicro: number; priceKnown: boolean } {
  const { price, matched } = priceFor(model);
  const baseUsd =
    (Math.max(0, promptTokens) / 1_000_000) * price.input +
    (Math.max(0, maxCompletionTokens) / 1_000_000) * price.output;
  return { costMicro: toMicroCeil(withCommission(baseUsd, commissionPercent)), priceKnown: matched };
}

/**
 * Actual debit (µUSD) from the provider's OWN reported cost (OpenRouter
 * `usage.cost`) — the charge basis. This is exact by definition (absorbs cache
 * discounts, reasoning tokens, tiers); we only add commission on top.
 */
export function quoteFromProviderCostMicro(
  providerCostUsd: number,
  commissionPercent: number
): { costMicro: number } {
  return { costMicro: toMicro(withCommission(Math.max(0, providerCostUsd), commissionPercent)) };
}

/**
 * Fallback actual debit (µUSD) from token counts × the price table, for the rare
 * case a managed turn produced no provider-reported cost. Rounds to nearest µUSD.
 */
export function quoteFromTokensMicro(
  model: string,
  promptTokens: number,
  completionTokens: number,
  commissionPercent: number
): { costMicro: number; priceKnown: boolean } {
  const { costUsd, priceKnown } = estimateCost(model, promptTokens, completionTokens);
  return { costMicro: toMicro(withCommission(costUsd, commissionPercent)), priceKnown };
}

// ===========================================================================
// Branded (Char catalog) pricing — the ALL-IN price the user pays, set by the
// admin per branded model. Decision B: the branded price IS what the user pays,
// so the global commission seam is BYPASSED here (treated as 0) — never stacked
// on top. These take the catalog price directly instead of substring-matching a
// model id (decision A), so which backend served the turn can't change the
// charge. Same µUSD integer math + rounding direction as the table functions.
// ===========================================================================

/** Admin-set per-model price: USD per 1M input/output tokens, all-in. */
export interface CatalogPrice {
  inputPerMillion: number;
  outputPerMillion: number;
}

function brandedCostUsd(
  price: CatalogPrice,
  promptTokens: number,
  completionTokens: number
): number {
  return (
    (Math.max(0, promptTokens) / 1_000_000) * Math.max(0, price.inputPerMillion) +
    (Math.max(0, completionTokens) / 1_000_000) * Math.max(0, price.outputPerMillion)
  );
}

/**
 * Pre-flight reserve ceiling (µUSD, rounded UP) at the branded all-in price:
 * prompt tokens + the full completion cap, no commission. priceKnown is always
 * true — the admin set the price, so it is never an UNKNOWN-table guess.
 */
export function quoteMaxFromPriceMicro(
  price: CatalogPrice,
  promptTokens: number,
  maxCompletionTokens: number
): { costMicro: number; priceKnown: boolean } {
  return {
    costMicro: toMicroCeil(brandedCostUsd(price, promptTokens, maxCompletionTokens)),
    priceKnown: true,
  };
}

/**
 * Actual debit (µUSD) at the branded all-in price from the real token counts.
 * This is the charge basis for a Char catalog turn — independent of which
 * backend (primary or fallback) served it. No commission. Rounds to nearest.
 */
export function quoteFromTokensPriceMicro(
  price: CatalogPrice,
  promptTokens: number,
  completionTokens: number
): { costMicro: number } {
  return { costMicro: toMicro(brandedCostUsd(price, promptTokens, completionTokens)) };
}
