// Live BYOK model-capability lookup — resilient, cached. The FIRST source for
// real context length (C) and output cap (O_max). OpenRouter's /models endpoint
// is PUBLIC (no API key), so we fetch it once and cache 12h: shared across all
// users, no per-user key, no rate-limit exposure. Everything degrades safely —
// a failure falls back to the bundled catalog snapshot, never throws, never
// blocks a turn.

import { unstable_cache } from "next/cache";
import { getModelCapsSnapshot, baseModelName } from "./tokenizer";

export interface ModelCapabilities {
  /** C — total context length (tokens). */
  contextWindow: number;
  /** O_max — max completion tokens; null when the provider doesn't report one. */
  maxOutput: number | null;
  /** Display name for the picker; falls back to the id. */
  name: string;
}

interface RawModel {
  id?: unknown;
  name?: unknown;
  context_length?: unknown;
  top_provider?: { max_completion_tokens?: unknown };
}

/** Parse OpenRouter's /models payload into id → caps. Lowercased ids; bad rows
 * skipped. Pure + exported so it's unit-testable without the network. */
export function parseOpenRouterModels(json: unknown): Map<string, ModelCapabilities> {
  const out = new Map<string, ModelCapabilities>();
  const data = (json as { data?: unknown })?.data;
  if (!Array.isArray(data)) return out;
  for (const m of data as RawModel[]) {
    const id = typeof m.id === "string" ? m.id.toLowerCase() : "";
    const c = Number(m.context_length);
    if (!id || !Number.isFinite(c) || c <= 0) continue;
    const o = Number(m.top_provider?.max_completion_tokens);
    const name = typeof m.name === "string" && m.name.trim() ? m.name : id;
    out.set(id, { contextWindow: c, maxOutput: Number.isFinite(o) && o > 0 ? o : null, name });
  }
  return out;
}

const ENDPOINTS: Record<string, string> = {
  openrouter: "https://openrouter.ai/api/v1/models",
};

async function fetchModelMap(source: string): Promise<Record<string, ModelCapabilities>> {
  const url = ENDPOINTS[source];
  if (!url) return {};
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) return {};
    return Object.fromEntries(parseOpenRouterModels(await res.json()));
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}

// One shared fetch per source, cached so the public endpoint is hit at most
// ~once per window regardless of user volume. The cache key has NO user identity
// → it is GLOBAL, shared across every user. CHAR_MODEL_CAPS_TTL_SECONDS controls
// the window (default 900s = 15min; clamped to ≥60s). A failure returns {} which
// only caches briefly, so a blip recovers fast. unstable_cache is the same
// primitive the discover/library lists use.
const TTL_SECONDS = Math.max(60, Number(process.env.CHAR_MODEL_CAPS_TTL_SECONDS) || 900);
const cachedMap = (source: string) =>
  unstable_cache(() => fetchModelMap(source), ["model-caps", source], {
    revalidate: TTL_SECONDS,
    tags: ["model-caps"],
  })();

/**
 * Real capabilities for `model` under `source`, or null if unknown. Tries the
 * live provider catalog first, then the bundled catalog snapshot; both safe.
 * Never throws — callers fall back to the operator's maxContextTokens.
 */
export async function getModelCapabilities(
  source: string,
  model: string | null | undefined
): Promise<ModelCapabilities | null> {
  if (!model || !model.trim()) return null;
  const map = await cachedMap(source).catch((): Record<string, ModelCapabilities> => ({}));
  const id = model.toLowerCase();
  const live = map[id] ?? map[baseModelName(model)];
  if (live) return live;
  const snap = getModelCapsSnapshot(model);
  return snap ? { ...snap, name: model } : null;
}

/** True when `source` has a cached public catalog we can serve the picker from. */
export function hasCachedCatalog(source: string): boolean {
  return Boolean(ENDPOINTS[source]);
}

/** Picker rows {id, name} from the shared cache — the SAME fetch the budget caps
 * use, so the dropdown is keyless, global, and never disagrees with C/O_max.
 * Empty on failure → caller falls back to its own listing. */
export async function listModelsCached(source: string): Promise<{ id: string; name: string }[]> {
  if (!ENDPOINTS[source]) return [];
  const map = await cachedMap(source).catch((): Record<string, ModelCapabilities> => ({}));
  return Object.entries(map).map(([id, c]) => ({ id, name: c.name }));
}
