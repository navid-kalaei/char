// Live BYOK model-capability lookup — resilient, cached. The FIRST source for
// real context length (C) and output cap (O_max). OpenRouter's /models endpoint
// is PUBLIC (no API key), so we fetch it once and cache 12h: shared across all
// users, no per-user key, no rate-limit exposure. Everything degrades safely —
// a failure falls back to the bundled catalog snapshot, never throws, never
// blocks a turn.

import { unstable_cache } from "next/cache";
import { getModelCapsSnapshot, baseModelName } from "@/lib/prompts/tokenizer";
import { getProvider } from "@/lib/connection/providers";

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

// Sources with a PUBLIC, keyless /models catalog we can fetch AND parse for live
// caps. OpenRouter-ONLY today — and this is NOT a stub to fill in per provider:
// `parseOpenRouterModels` below is specific to OpenRouter's payload shape, so
// adding a source here also requires writing its own parser. A source NOT in this
// set has no public catalog BY DESIGN (it is keyed / per-user, or unparsed) —
// never read the empty `[]`/`{}` result as "this provider has no models" (Item
// 11: this was a one-key `Record` that silently returned {} for everything else).
const PUBLIC_MODEL_CATALOG_SOURCES: ReadonlySet<string> = new Set(["openrouter"]);

/** True when `source` exposes a public keyless catalog we fetch+parse (OpenRouter). */
function hasPublicModelCatalog(source: string): boolean {
  return PUBLIC_MODEL_CATALOG_SOURCES.has(source);
}

/** The /models URL for a public-catalog source, derived from the SINGLE provider
 *  list (no duplicated host): the ProviderDef `baseUrl` + "/models". */
function publicCatalogUrl(source: string): string | null {
  if (!hasPublicModelCatalog(source)) return null;
  const base = getProvider(source)?.baseUrl;
  return base ? `${base.replace(/\/+$/, "")}/models` : null;
}

async function fetchModelMap(source: string): Promise<Record<string, ModelCapabilities>> {
  const url = publicCatalogUrl(source);
  if (!url) return {};
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) {
      // Drain the unread body so undici releases the socket now, not at GC.
      void res.body?.cancel().catch(() => {});
      return {};
    }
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
// `Number(x) || 900` is NaN-safe and floored to ≥60 (0 isn't meaningful for a
// TTL), so numEnv would only differ by letting a literal "0" through — audit #20
// deliberately left this; see docs/archive/code-quality/code-fragility-audit.md #20.
// eslint-disable-next-line no-restricted-syntax -- audit #20 exception (see note above)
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
  return hasPublicModelCatalog(source);
}

/** Picker rows {id, name} from the shared cache — the SAME fetch the budget caps
 * use, so the dropdown is keyless, global, and never disagrees with C/O_max.
 * Empty on failure → caller falls back to its own listing. */
export async function listModelsCached(source: string): Promise<{ id: string; name: string }[]> {
  if (!hasPublicModelCatalog(source)) return [];
  const map = await cachedMap(source).catch((): Record<string, ModelCapabilities> => ({}));
  return Object.entries(map).map(([id, c]) => ({ id, name: c.name }));
}

// ── Structured-output capability for the memory extractor (Concern 1) ────────
//
// Extraction asks a model for JSON. The default path prompts for it and runs a
// tolerant parser (entity-extraction.ts `parseUpserts`) — brittle but PERMISSIVE
// (it reuses the turn model, which is NSFW-friendly by construction). Where a
// model is KNOWN to support provider structured output we instead force a strict
// schema via the AI SDK `generateObject`, which picks the wire format per
// provider (OpenAI → `response_format: json_schema` strict, Anthropic → a forced
// tool call, OpenRouter → its structured-outputs passthrough), so malformed
// output becomes essentially impossible.
//
// THE LOAD-BEARING CAVEAT (why this is an allowlist, not "on wherever it parses"):
// some providers apply STRICTER content filters in JSON/tool mode, which would
// break extraction on the NSFW chats this app exists to serve. So structured
// output is OPT-IN BY CAPABILITY and always falls back to the permissive
// free-text path — never the only route. A JSON-mode `content_filter` is treated
// as a `failed` extraction (holds the pointer, retried next turn / handed to the
// future escalation router), never silently dropped. See Concern 1b + 3.
//
// Policy is deliberately CONSERVATIVE (owner's choice, 2026-07-03):
//   • Managed Char models — opt-in PER MODEL via the catalog `structuredOutput`
//     flag (data/char-models.yaml). The admin knows the real backend and whether
//     JSON-mode filtering is safe for it; default OFF, so nothing changes until a
//     model is explicitly flagged.
//   • BYOK — only the `openai` source, AND ONLY when it points at the real OpenAI
//     endpoint: native strict json_schema, and the SAME content policy as the
//     user's chat turn (no NSFW regression the permissive turn model wouldn't also
//     hit). A custom reverse-proxy / base-URL override (`reverseProxy`/`customUrl`)
//     means the endpoint may be an arbitrary OpenAI-COMPATIBLE proxy that does NOT
//     honor `response_format: json_schema strict` — it would hard-400 the call
//     (gap-5), so we keep it on the free-text path. Everything else stays free-text.
//
// The deploy-time guard (gap-7) stops a mis-flagged CATALOG model shipping, but a
// reverse-proxy override or a provider changing behavior post-deploy can still
// hard-error the structured call — so the runtime ALSO falls back to the free-text
// parser on a thrown hard error (gap-3, entity-extraction.ts). This gate is the
// cheap preventive half; the runtime fallback is the safety net.
//
// To widen later, set `byokStructuredOutput: true` on the provider's ProviderDef
// (lib/providers.ts) — the single provider list is the allowlist, so a new
// capable source flips one flag instead of being silently excluded by omission
// (Item 11; azure_openai now carries it). To key managed backends off the live
// OpenRouter `supported_parameters` this module already fetches, extend the
// managed branch — the classification/fallback machinery in entity-extraction
// handles the rest unchanged.

export interface StructuredExtractionCapability {
  /** True when the active model/provider is on the structured-output allowlist. */
  supported: boolean;
  /** Why — for the debug log / telemetry, not user-facing. */
  reason: "managed-flag" | "byok-source" | "unsupported" | "byok-custom-endpoint";
}

/**
 * Decide whether THIS extraction call should force provider structured output.
 * `managed` distinguishes the Char-catalog path (flag-gated) from BYOK
 * (source-gated); `catalogStructuredOutput` is the branded model's opt-in flag.
 * `hasCustomEndpoint` (BYOK only) is true when the connection carries a custom
 * reverse-proxy / base-URL override — such an endpoint isn't provably the real
 * provider, so strict json_schema can't be assumed (gap-5). Pure + synchronous —
 * no network, safe to call on every extraction.
 */
export function structuredExtractionCapability(params: {
  managed: boolean;
  catalogStructuredOutput?: boolean;
  source: string;
  hasCustomEndpoint?: boolean;
}): StructuredExtractionCapability {
  if (params.managed) {
    return params.catalogStructuredOutput === true
      ? { supported: true, reason: "managed-flag" }
      : { supported: false, reason: "unsupported" };
  }
  if (getProvider(params.source)?.byokStructuredOutput) {
    // A reverse-proxied BYOK endpoint may not honor strict json_schema — forcing
    // it would 400 (a wasted call the free-text path avoids). Stay free-text.
    return params.hasCustomEndpoint
      ? { supported: false, reason: "byok-custom-endpoint" }
      : { supported: true, reason: "byok-source" };
  }
  return { supported: false, reason: "unsupported" };
}
