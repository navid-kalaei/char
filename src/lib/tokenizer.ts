// Real per-model tokenizers, with the char/4 heuristic as the graceful
// fallback for models we don't have a tokenizer for.
//
// Resolution follows the active connection's model string (which may carry an
// OpenRouter-style "vendor/model" or Workers-AI "@cf/vendor/model" prefix):
//   - OpenAI o200k_base (gpt-4o / gpt-4.1 / gpt-5 / o1-o4)  → js-tiktoken
//   - OpenAI cl100k_base (gpt-4 / gpt-3.5 / embeddings)     → js-tiktoken
//   - Llama 3.x (BPE, 128k vocab)                           → llama3-tokenizer-js
//   - Llama 1/2 (SentencePiece)                             → llama-tokenizer-js
//   - Mistral / Mixtral (SentencePiece)                     → mistral-tokenizer-js
//   - anything else (Claude, Gemini, custom endpoints, …)   → char/4 heuristic
//
// All tokenizers are pure JS (no wasm/native deps) and load lazily: routes
// `await preloadTokenizer(model)` once up front, then every count in that
// request (composer budget math, lorebook entry costs) is synchronous and
// exact. The encoder cache is global and immutable-after-load — it holds no
// per-user state, so sharing it across requests/users is safe.

/** Identifies which real tokenizer a model resolves to. */
export type TokenizerId =
  | "o200k_base"
  | "cl100k_base"
  | "llama3"
  | "llama"
  | "mistral";

/** What `countTokens` falls back to when no real tokenizer is loaded. */
export const HEURISTIC: "heuristic" = "heuristic";

/** Chars per token for the fallback heuristic (English + light markup). */
const CHARS_PER_TOKEN = 4;

type CountFn = (text: string) => number;

// Loaded encoders, keyed by tokenizer id. Populated by preloadTokenizer();
// read synchronously by countTokens(). Never mutated after a key is set.
const loaded = new Map<TokenizerId, CountFn>();
// In-flight loads, so concurrent requests share one import.
const loading = new Map<TokenizerId, Promise<CountFn>>();

/**
 * Normalise a connection model string for matching: lowercase, and keep only
 * the segment after the last "/" so OpenRouter ("openai/gpt-4o-mini") and
 * Workers AI ("@cf/meta/llama-3.1-8b-instruct") ids match their base model.
 */
function baseModelName(model: string): string {
  const lower = model.trim().toLowerCase();
  const slash = lower.lastIndexOf("/");
  return slash === -1 ? lower : lower.slice(slash + 1);
}

/** Which real tokenizer (if any) a model id resolves to. */
export function resolveTokenizerId(
  model: string | null | undefined
): TokenizerId | null {
  if (!model || !model.trim()) return null;
  const name = baseModelName(model);

  // OpenAI — newest first. o1/o3/o4 must match as a leading segment, not as a
  // substring (e.g. "llama-3.1-70b" contains "o1" if matched naively... it
  // doesn't, but "nous-capybara-o1" style names would).
  if (/^(gpt-4o|gpt-4\.1|gpt-5|chatgpt|o[134])(\b|[-_.])?/.test(name)) {
    return "o200k_base";
  }
  if (/^(gpt-4|gpt-3\.5|gpt-35|text-embedding)/.test(name)) {
    return "cl100k_base";
  }

  // Llama 3.x uses a 128k-vocab BPE tokenizer; 1/2 use SentencePiece.
  if (/llama-?3/.test(name)) return "llama3";
  if (/llama/.test(name)) return "llama";

  // Mistral family — SentencePiece across 7b/8x7b/large/nemo/codestral.
  if (/(mistral|mixtral|ministral|codestral)/.test(name)) return "mistral";

  return null;
}

async function loadTokenizer(id: TokenizerId): Promise<CountFn> {
  switch (id) {
    case "o200k_base": {
      const [{ Tiktoken }, ranks] = await Promise.all([
        import("js-tiktoken/lite"),
        import("js-tiktoken/ranks/o200k_base"),
      ]);
      const enc = new Tiktoken(ranks.default);
      return (text) => enc.encode(text).length;
    }
    case "cl100k_base": {
      const [{ Tiktoken }, ranks] = await Promise.all([
        import("js-tiktoken/lite"),
        import("js-tiktoken/ranks/cl100k_base"),
      ]);
      const enc = new Tiktoken(ranks.default);
      return (text) => enc.encode(text).length;
    }
    case "llama3": {
      const { default: tok } = await import("llama3-tokenizer-js");
      return (text) => tok.encode(text, { bos: false, eos: false }).length;
    }
    case "llama": {
      const { default: tok } = await import("llama-tokenizer-js");
      // No BOS (we count content, not request framing); keep the preceding
      // space — SentencePiece expects it and drops a token without it.
      return (text) => tok.encode(text, false, true).length;
    }
    case "mistral": {
      const { default: tok } = await import("mistral-tokenizer-js");
      return (text) => tok.encode(text, false, true).length;
    }
  }
}

/**
 * Load (and cache) the real tokenizer for a model. Call once at request entry;
 * afterwards `countTokens`/`estimateTokens` for that model are sync and exact.
 * Resolves to the tokenizer id that's now active, or null for unknown models
 * (which keep the char/4 heuristic). Never throws — a failed import logs and
 * falls back to the heuristic.
 */
export async function preloadTokenizer(
  model: string | null | undefined
): Promise<TokenizerId | null> {
  const id = resolveTokenizerId(model);
  if (!id) return null;
  if (loaded.has(id)) return id;
  let pending = loading.get(id);
  if (!pending) {
    pending = loadTokenizer(id);
    loading.set(id, pending);
  }
  try {
    const fn = await pending;
    loaded.set(id, fn);
    return id;
  } catch (err) {
    console.warn(`Tokenizer ${id} failed to load; using char/4 heuristic`, err);
    return null;
  } finally {
    loading.delete(id);
  }
}

/**
 * Which counter `countTokens(text, model)` would use right now:
 * the resolved tokenizer id if it's loaded, otherwise "heuristic".
 */
export function activeTokenizer(
  model: string | null | undefined
): TokenizerId | typeof HEURISTIC {
  const id = resolveTokenizerId(model);
  return id && loaded.has(id) ? id : HEURISTIC;
}

/** True when counts for this model are exact (real tokenizer resolved AND loaded). */
export function isExactTokenizer(model: string | null | undefined): boolean {
  return activeTokenizer(model) !== HEURISTIC;
}

/**
 * Count tokens for `text` under `model`'s tokenizer. Synchronous: uses the
 * preloaded encoder when available, else the char/4 heuristic. Never < 0.
 */
export function countTokens(
  text: string,
  model?: string | null
): number {
  if (!text) return 0;
  const id = resolveTokenizerId(model);
  const fn = id ? loaded.get(id) : undefined;
  if (fn) return fn(text);
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

// === Model context-window sizes (total tokens). =============================
// First match wins; patterns test against the lowercased base model name.
// Conservative where families diverge. Unknown models return null — callers
// fall back to the configured maxContextTokens budget.
const CONTEXT_LIMITS: Array<[RegExp, number]> = [
  // OpenAI
  [/^gpt-4\.1/, 1_047_576],
  [/^gpt-5/, 400_000],
  [/^(o1|o3|o4)(\b|[-_.])?/, 200_000],
  [/^(gpt-4o|chatgpt-4o)/, 128_000],
  [/^gpt-4-turbo/, 128_000],
  [/^gpt-4-32k/, 32_768],
  [/^gpt-4/, 8_192],
  [/^(gpt-3\.5|gpt-35)-turbo-16k/, 16_385],
  [/^(gpt-3\.5|gpt-35)/, 16_385],
  // Anthropic
  [/^claude/, 200_000],
  // Google
  [/^gemini-1\.5-pro/, 2_097_152],
  [/^gemini/, 1_048_576],
  // Meta Llama
  [/llama-?3\.[123]/, 131_072],
  [/llama-?3/, 8_192],
  [/llama-?2/, 4_096],
  // Mistral
  [/(mistral-large|mistral-nemo|ministral)/, 131_072],
  [/(mixtral|mistral|codestral)/, 32_768],
  // DeepSeek
  [/deepseek/, 131_072],
  // Qwen
  [/qwen/, 131_072],
];

/** Known total context-window size for a model, or null if we don't know it. */
export function getModelContextLimit(
  model: string | null | undefined
): number | null {
  if (!model || !model.trim()) return null;
  const name = baseModelName(model);
  for (const [pattern, limit] of CONTEXT_LIMITS) {
    if (pattern.test(name)) return limit;
  }
  return null;
}
