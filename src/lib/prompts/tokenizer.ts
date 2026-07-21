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

import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { assertNever } from "@/lib/utils";
import { reportError } from "@/lib/report-error";

/** The real tokenizers a model can resolve to. The ONE list — the `TokenizerId`
 *  union is derived from it, so the admin dropdown and the edit route's request
 *  enum can never drift from (or silently drop) a member. */
export const TOKENIZER_IDS = [
  "o200k_base",
  "cl100k_base",
  "llama3",
  "llama",
  "mistral",
] as const;

/** Identifies which real tokenizer a model resolves to. */
export type TokenizerId = (typeof TOKENIZER_IDS)[number];

/** What `countTokens` falls back to when no real tokenizer is loaded. */
export const HEURISTIC: "heuristic" = "heuristic";

/** Chars per token for the fallback heuristic (English + light markup).
 *  NOTE: unrelated to `PER_MESSAGE_OVERHEAD` in tokens.ts, which also happens to
 *  be 4 — a chars-per-token ratio vs a per-message overhead (audit #10). */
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
export function baseModelName(model: string): string {
  const lower = model.trim().toLowerCase();
  const slash = lower.lastIndexOf("/");
  return slash === -1 ? lower : lower.slice(slash + 1);
}

/**
 * Which real tokenizer (if any) a model id resolves to by name-sniffing.
 *
 * `explicit` (Item 13 SITE B) short-circuits the sniff: MANAGED turns pass the
 * catalog's authoritative tokenizer id here so a branded id (which no sniffer
 * recognises) doesn't silently drop to char/4. It wins whenever set; the name
 * sniff is only the fallback (and the sole path for BYOK, which passes nothing).
 */
export function resolveTokenizerId(
  model: string | null | undefined,
  explicit?: TokenizerId | null
): TokenizerId | null {
  if (explicit) return explicit;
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
    // Exhaustive over TokenizerId — a new id must add a loader here, or this
    // fails to compile instead of silently returning undefined.
    default:
      return assertNever(id);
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
  model: string | null | undefined,
  explicit?: TokenizerId | null
): Promise<TokenizerId | null> {
  const id = resolveTokenizerId(model, explicit);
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
  model: string | null | undefined,
  explicit?: TokenizerId | null
): TokenizerId | typeof HEURISTIC {
  const id = resolveTokenizerId(model, explicit);
  return id && loaded.has(id) ? id : HEURISTIC;
}

/** True when counts for this model are exact (real tokenizer resolved AND loaded).
 * `explicit` (Item 13) lets a managed turn assert its catalog tokenizer so the
 * exact-vs-heuristic safety margin is right even for a branded model id. */
export function isExactTokenizer(
  model: string | null | undefined,
  explicit?: TokenizerId | null
): boolean {
  return activeTokenizer(model, explicit) !== HEURISTIC;
}

/**
 * Count tokens for `text` under `model`'s tokenizer. Synchronous: uses the
 * preloaded encoder when available, else the char/4 heuristic. Never < 0.
 */
export function countTokens(
  text: string,
  model?: string | null,
  explicit?: TokenizerId | null
): number {
  if (!text) return 0;
  const id = resolveTokenizerId(model, explicit);
  const fn = id ? loaded.get(id) : undefined;
  if (fn) return fn(text);
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

// === Model context-window sizes (total tokens). =============================
// Data-driven, not pattern-guessed: real C/O_max from a snapshot of OpenRouter's
// public catalog (data/model-context-windows.json, regenerated by
// scripts/fetch-model-windows.mjs). This is the OFFLINE FALLBACK; the live fetch
// in model-capabilities.ts is preferred. Unknown ids return null — callers fall
// back to the configured maxContextTokens budget.
interface SnapModel {
  c: number;
  o: number | null;
}

// #15: the snapshot is an internal artifact, but a structurally-wrong entry
// (string `c`, missing field) used to be `as`-cast straight into context-window
// and cost math — silent corruption. Validate per entry: a bad entry is DROPPED
// and reported, the rest still serve. `o` alone degrades to null (unknown
// output cap is safe); a bad `c` kills the entry — a wrong window is the harm.
const snapModelSchema = z.looseObject({
  c: z.number().finite().positive(),
  o: z.number().nullable().catch(null),
});

type SnapshotReporter = (message: string, ids: string[]) => void;
const defaultSnapshotReport: SnapshotReporter = (message, ids) => {
  console.error(`[tokenizer-snapshot] ${message}`, ids);
  reportError("tokenizer-snapshot", new Error(message), { ids: ids.slice(0, 20) });
};

/** Validate a parsed model-context-windows.json payload into the snapshot map.
 *  Exported for the context-budget suite; `report` is a test seam. */
export function parseModelWindowSnapshot(
  raw: unknown,
  report: SnapshotReporter = defaultSnapshotReport,
): Record<string, SnapModel> {
  const root = z.looseObject({ models: z.record(z.string(), z.unknown()).catch({}) }).safeParse(raw);
  if (!root.success) {
    report("model-context-windows.json root is not an object", []);
    return {};
  }
  const out: Record<string, SnapModel> = {};
  const dropped: string[] = [];
  for (const [id, v] of Object.entries(root.data.models)) {
    const m = snapModelSchema.safeParse(v);
    if (m.success) out[id] = { c: m.data.c, o: m.data.o };
    else dropped.push(id);
  }
  if (dropped.length > 0) {
    report(`dropped ${dropped.length} malformed model-window entries`, dropped);
  }
  return out;
}

let SNAP: Record<string, SnapModel> = {};
try {
  const file = path.join(process.cwd(), "data", "model-context-windows.json");
  SNAP = parseModelWindowSnapshot(JSON.parse(readFileSync(file, "utf8")));
} catch {
  SNAP = {}; // missing/unreadable snapshot file — the live fetch remains the primary source
}
// Index by base model name too, so a bare "claude-3.5-sonnet" matches the
// catalog's "anthropic/claude-3.5-sonnet". Full-id collisions win.
const BY_BASE: Record<string, SnapModel> = {};
for (const [id, m] of Object.entries(SNAP)) {
  const base = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
  if (!(base in BY_BASE)) BY_BASE[base] = m;
}

// Conservative base-name resolution for a BYOK model with no exact match. Tries
// separator drift (claude-3-5↔3.5) first; then, for known families, the MINIMUM
// C among same-tier catalog rows — safe by construction: never overstates the
// window (no overflow), just lifts the floor above 8192. Tier is fixed
// (sonnet≠opus) so it never borrows a bigger sibling's capacity.
function familyMinCaps(base: string): SnapModel | undefined {
  // A family is a predicate over catalog base names. We take the MIN C among
  // matches so a new sibling never inherits a bigger model's window.
  const match: ((id: string) => boolean) | null = base.startsWith("claude")
    ? ((tier = (base.match(/opus|sonnet|haiku/) ?? [])[0]) => (id: string) => id.startsWith("claude") && (!tier || id.includes(tier)))()
    : base.includes("gemini")
      ? ((tier = (base.match(/pro|flash/) ?? [])[0]) => (id: string) => id.startsWith("gemini") && (!tier || id.includes(tier)))()
      : base.includes("grok")
        ? (id: string) => id.startsWith("grok")
        : /^o\d/.test(base)
          ? (id: string) => /^o\d/.test(id) // OpenAI reasoning o-series
          : base.startsWith("gpt")
            ? (id: string) => id.startsWith("gpt") // OpenAI gpt-*: conservative min
            : /mistral|ministral|mixtral/.test(base)
              ? ((t = (base.match(/large|medium|small|nemo/) ?? [])[0]) => (id: string) => /mistral|ministral|mixtral/.test(id) && (!t || id.includes(t)))()
              : base.startsWith("deepseek")
                ? (id: string) => id.startsWith("deepseek")
                : base.startsWith("qwen")
                  ? (id: string) => id.startsWith("qwen")
                  : base.includes("llama")
                    ? (id: string) => id.includes("llama")
                    : null;
  if (!match) return undefined;
  let best: SnapModel | undefined;
  for (const [id, m] of Object.entries(BY_BASE)) {
    if (match(id) && (!best || m.c < best.c)) best = m;
  }
  return best;
}

/** Real C + O_max for a model from the bundled catalog snapshot, or null. */
export function getModelCapsSnapshot(
  model: string | null | undefined
): { contextWindow: number; maxOutput: number | null } | null {
  if (!model || !model.trim()) return null;
  const id = model.trim().toLowerCase();
  const base = baseModelName(id);
  const hit =
    SNAP[id] ??
    BY_BASE[base] ??
    BY_BASE[base.replace(/-(\d)-(\d)/g, "-$1.$2")] ??
    BY_BASE[base.replace(/\.(\d)/g, "-$1")] ??
    familyMinCaps(base);
  return hit ? { contextWindow: hit.c, maxOutput: hit.o } : null;
}

/** Known total context-window size for a model, or null if we don't know it. */
export function getModelContextLimit(
  model: string | null | undefined
): number | null {
  return getModelCapsSnapshot(model)?.contextWindow ?? null;
}
