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
