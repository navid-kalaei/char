// Per-model price table for the usage/audit log. Costs are estimates: provider
// pricing isn't part of the connection contract, so this is a curated table the
// operator can extend. The figure is computed AT WRITE TIME and stored on the
// usage row, so historical rows stay stable even if this table later changes.
//
// Prices are USD per 1,000,000 tokens. Models are matched by WHOLE-SEGMENT run
// on the lowercased id (split on `/ - . : _` + whitespace), most-specific key
// first — that absorbs provider prefixes (OpenRouter's
// "anthropic/claude-3-5-sonnet", "openai/gpt-4o-mini") and Azure deployment
// mangling without an entry per variant, WITHOUT the raw-substring hazard where a
// short key like "o3" would hit inside an unrelated id ("turbo3x"). Unknown
// models fall back to a conservative rate and are flagged (`priceKnown: false`)
// so the UI/analytics can mark the cost as a rough estimate rather than a quote.
//
// NOTE (Item 11): for MANAGED turns this table is only the COGS/margin FALLBACK.
// The base cost prefers the provider's reported cost, then the operator-declared
// catalog backend cost (data/char-models.yaml `backends[].cost`); it name-sniffs
// here only when neither is available (see quoteBaseCostMicro). The USER charge
// NEVER touches this table — it is the branded catalog price
// (quoteFromTokensPriceMicro). So a mis-hit here skews margin/analytics, not a
// user debit. This table also feeds BYOK display estimates (no catalog cost).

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

// Split a lowercased model id into comparable segments on any delimiter run
// (slash, dash, dot, colon, underscore, whitespace). "anthropic/claude-3-5-sonnet"
// → ["anthropic","claude","3","5","sonnet"]. Empty segments are dropped.
function segments(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[/\-.:_\s]+/)
    .filter(Boolean);
}

// True when `keySegs` occurs as a CONTIGUOUS run of whole segments inside
// `modelSegs`. Whole-segment matching (vs raw substring) is what stops a short
// key like "o3" (segments ["o3"]) hitting inside an unrelated id ("turbo3x" →
// ["turbo3x"]) while still absorbing provider prefixes ("openai/o3-mini" →
// ["openai","o3","mini"] contains ["o3","mini"] AND ["o3"]).
function containsSegmentRun(modelSegs: string[], keySegs: string[]): boolean {
  if (keySegs.length === 0 || keySegs.length > modelSegs.length) return false;
  outer: for (let i = 0; i + keySegs.length <= modelSegs.length; i++) {
    for (let j = 0; j < keySegs.length; j++) {
      if (modelSegs[i + j] !== keySegs[j]) continue outer;
    }
    return true;
  }
  return false;
}

// Precompute each key's segments once, ordered MOST-SPECIFIC first (more
// segments, then longer string) so "claude-3-5-sonnet" wins over "claude-sonnet"
// and "gpt-4o-mini" over "gpt-4o".
const PRICE_KEYS: { key: string; segs: string[] }[] = Object.keys(PRICES)
  .map((key) => ({ key, segs: segments(key) }))
  .sort((a, b) => b.segs.length - a.segs.length || b.key.length - a.key.length);

function priceFor(model: string): { price: Price; matched: boolean } {
  const segs = segments(model);
  for (const { key, segs: keySegs } of PRICE_KEYS) {
    if (containsSegmentRun(segs, keySegs)) {
      const price = PRICES[key]; // key came from Object.keys(PRICES) → always present
      if (price) return { price, matched: true };
    }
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
/**
 * Pre-flight reserve pad. The provider bills its OWN token counts, which can exceed
 * our estimate on both sides (a reasoning model bills thinking as completion; a
 * tokenizer mismatch moves the prompt side) — so hold a little over and release the
 * unused portion at settle. ONE constant: chat turns, task runs and the studio free
 * grant all size their hold with it, and the grant only stays big enough to cover a
 * turn because it is quoted the same way the turn is.
 * Tune via the settle-exceeds-reserve alert (settleTurn).
 */
export const RESERVE_PAD = 1.3;

/** The padded hold for one call: the branded max cost, plus RESERVE_PAD. */
export function reserveMicro(
  price: CatalogPrice,
  promptTokens: number,
  maxCompletionTokens: number
): number {
  return Math.ceil(quoteMaxFromPriceMicro(price, promptTokens, maxCompletionTokens).costMicro * RESERVE_PAD);
}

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

/**
 * COGS/margin BASE cost (µUSD) for a managed turn — the operator's REAL upstream
 * spend, NOT what the user is charged (that is always the branded
 * `quoteFromTokensPriceMicro(charModel.price, …)`). Resolution, most-authoritative
 * first (Item 11 — stop managed COGS depending on name-sniffing):
 *   1. `providerCostUsd` — the backend's OWN reported cost (exact, absorbs cache
 *      discounts/tiers) → `priceKnown: true`.
 *   2. `backendCost` — the operator-declared catalog cost for the SERVED backend
 *      (`data/char-models.yaml` `backends[].cost`) → `priceKnown: true`. This is
 *      the escape hatch from the substring table: the admin knows the real backend
 *      and its rate, so which model id served can't mis-hit the table.
 *   3. substring `PRICES` table — segment-safe estimate keyed off the real model
 *      id; `priceKnown: false` for a genuinely unknown model so the caller can
 *      record the base as an ESTIMATE (`baseCostEstimated`), not a quote.
 * Always commission-free (base IS the COGS). This is the SINGLE home of the
 * base-cost decision — every managed meter site (chat / summary / extraction)
 * calls it so the branches can't drift.
 */
export function quoteBaseCostMicro(args: {
  providerCostUsd: number | null;
  backendCost?: CatalogPrice | null;
  realModel: string;
  promptTokens: number;
  completionTokens: number;
}): { costMicro: number; priceKnown: boolean } {
  if (args.providerCostUsd != null) {
    return {
      costMicro: quoteFromProviderCostMicro(args.providerCostUsd, 0).costMicro,
      priceKnown: true,
    };
  }
  if (args.backendCost) {
    return {
      costMicro: quoteFromTokensPriceMicro(args.backendCost, args.promptTokens, args.completionTokens)
        .costMicro,
      priceKnown: true,
    };
  }
  return quoteFromTokensMicro(args.realModel, args.promptTokens, args.completionTokens, 0);
}
