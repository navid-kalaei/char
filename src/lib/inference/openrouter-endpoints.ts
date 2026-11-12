// OpenRouter's per-HOST metadata for one model id — `GET /api/v1/models/:id/
// endpoints` — parsed at the boundary (fragility rule 4) into the ONE
// `HostEndpoint` shape that eligibility (routing-policy.ts), the deploy gate
// (scripts/check-catalog.mjs), the survey (scripts/provider-survey.mjs) and the
// host-health sweep all read. Before this module each script hand-rolled its
// own fetch + field picking, and they disagreed on what a "slug" was.
//
// Two facts about the payload that shaped the normalization:
//   • uptime and latency percentiles come back `null` UNAUTHENTICATED — pass a
//     key, or the survey is blind to exactly the columns it exists for;
//   • `pricing.prompt` is post-discount, and `pricing.overrides` prices some
//     hosts by UTC hour/weekday (DeepSeek: $0.66 ↔ $1.32/M). A host's price for
//     any decision here is its WORST slot, so a model that is eligible at noon
//     is eligible at 03:00 too.

import { z } from "zod";
import type { HostEndpoint } from "@/lib/inference/routing-policy";
import { bareSlug } from "@/lib/inference/routing-policy";

const PriceLeg = z.union([z.string(), z.number()]).nullable().optional();
const Percentiles = z.object({ p50: z.number().nullable().optional(), p90: z.number().nullable().optional() }).loose();

const EndpointSchema = z
  .object({
    tag: z.string(),
    provider_name: z.string().nullable().optional(),
    quantization: z.string().nullable().optional(),
    context_length: z.number().nullable().optional(),
    max_completion_tokens: z.number().nullable().optional(),
    supported_parameters: z.array(z.string()).nullable().optional(),
    uptime_last_30m: z.number().nullable().optional(),
    uptime_last_1d: z.number().nullable().optional(),
    latency_last_30m: Percentiles.nullable().optional(),
    throughput_last_30m: Percentiles.nullable().optional(),
    pricing: z
      .object({
        prompt: PriceLeg,
        completion: PriceLeg,
        discount: z.number().nullable().optional(),
        overrides: z.array(z.object({ prompt: PriceLeg, completion: PriceLeg }).loose()).nullable().optional(),
      })
      .loose()
      .nullable()
      .optional(),
  })
  .loose();

const ResponseSchema = z.object({ data: z.object({ endpoints: z.array(EndpointSchema) }).loose() }).loose();

const PER_MILLION = 1_000_000;

/** USD/token (string or number) → USD per 1M tokens; null for absent/garbage.
 *  OpenRouter's "-1" is its dynamic-pricing sentinel, not a price. */
function perMillion(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  // 6 dp: OpenRouter quotes per-token prices to ~9 significant digits, and
  // 0.00000396 × 1e6 is 3.9600000000000004 in binary — the tidy figure is the
  // real one.
  return Number.isFinite(n) && n >= 0 ? Number((n * PER_MILLION).toFixed(6)) : null;
}

/**
 * Parse one endpoints payload into deduped, normalized hosts. Exported (and
 * pure) so the shape is unit-tested against a captured payload without the
 * network. Unknown → empty list, never a throw: a caller that cannot read the
 * roster must SAY so (rule 7), which `fetchEndpoints` does via `ok:false`.
 */
export function parseEndpoints(json: unknown): { ok: true; endpoints: HostEndpoint[] } | { ok: false; error: string } {
  const parsed = ResponseSchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: `unexpected /endpoints shape: ${parsed.error.issues[0]?.message ?? "?"}` };
  const seen = new Set<string>();
  const out: HostEndpoint[] = [];
  for (const e of parsed.data.data.endpoints) {
    // One row per host: OpenRouter repeats a host per region under one tag.
    if (seen.has(e.tag)) continue;
    seen.add(e.tag);
    const pricing = e.pricing ?? null;
    const discount = pricing?.discount != null && Number.isFinite(pricing.discount) ? pricing.discount : 0;
    const slots = pricing ? [pricing, ...(pricing.overrides ?? [])] : [];
    const worst = (leg: "prompt" | "completion") => {
      const values = slots.map((s) => perMillion(s[leg])).filter((n): n is number => n != null);
      return values.length ? Math.max(...values) : null;
    };
    const worstPrompt = worst("prompt");
    const worstCompletion = worst("completion");
    const undiscount = (n: number) => (discount > 0 && discount < 1 ? n / (1 - discount) : n);
    out.push({
      tag: e.tag,
      slug: bareSlug(e.tag),
      providerName: e.provider_name ?? "?",
      quantization: e.quantization ?? null,
      contextLength: e.context_length ?? null,
      maxCompletionTokens: e.max_completion_tokens ?? null,
      supportedParameters: e.supported_parameters ?? [],
      price: worstPrompt != null && worstCompletion != null ? { prompt: worstPrompt, completion: worstCompletion } : null,
      listWorst:
        worstPrompt != null && worstCompletion != null
          ? { prompt: undiscount(worstPrompt), completion: undiscount(worstCompletion) }
          : null,
      discount,
      timeVarying: (pricing?.overrides?.length ?? 0) > 0,
      uptime30m: e.uptime_last_30m ?? null,
      uptime1d: e.uptime_last_1d ?? null,
      latencyP50Ms: e.latency_last_30m?.p50 ?? null,
      latencyP90Ms: e.latency_last_30m?.p90 ?? null,
      throughputP50: e.throughput_last_30m?.p50 ?? null,
    });
  }
  return { ok: true, endpoints: out };
}

export type EndpointsResult = ReturnType<typeof parseEndpoints>;

/**
 * Fetch + parse the roster for one OpenRouter model id. `apiKey` unlocks the
 * uptime/latency columns. Never throws — network and shape failures come back
 * as `ok:false` with the reason, so every caller distinguishes "no hosts" from
 * "couldn't look".
 */
export async function fetchEndpoints(
  modelId: string,
  opts: { apiKey?: string | null; timeoutMs?: number; fetchImpl?: typeof fetch } = {}
): Promise<EndpointsResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`https://openrouter.ai/api/v1/models/${modelId}/endpoints`, {
      headers: opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {},
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return parseEndpoints(await res.json());
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// --- zero-data-retention roster (private chats) -------------------------------
//
// `GET /api/v1/endpoints/zdr` (public, no key; read 2026-11-12, ~1 MB) lists
// every ZDR endpoint across ALL models: `{ data: [{ model_id, tag,
// provider_name, pricing, supported_parameters, context_length, …,
// safety_retention }] }` — the same per-host fields as `/models/:id/endpoints`
// plus `model_id` and `safety_retention`. Docs:
// https://openrouter.ai/docs/guides/features/zdr.
//
// `safety_retention: true` marks a host that MAY keep prompts for abuse review
// — OpenRouter lists it here and routes `zdr: true` to it unless the ACCOUNT is
// set to "ZDR only" (no per-request opt-out exists). A private chat's promise
// is no retention, so only `safety_retention === false` counts. A row that
// omits the field counts as retaining: if OpenRouter drops it, every model
// goes ineligible (loud) rather than every model staying eligible (silent).
//
// A private turn ENFORCES this per request by narrowing `provider.only` to the
// strict hosts (provider.ts `managedProviderBlock`). `only` names PROVIDER
// slugs, not endpoints, so a provider that has ANY retaining endpoint for the
// model is dropped entirely: naming it in `only` would admit that endpoint too.

export const ZDR_ENDPOINTS_URL = "https://openrouter.ai/api/v1/endpoints/zdr";

const ZdrRowSchema = z
  .object({ model_id: z.string(), tag: z.string().optional(), safety_retention: z.boolean().nullable().optional() })
  .loose();
const ZdrResponseSchema = z.object({ data: z.array(z.unknown()) }).loose();

/** Strict-ZDR hosts per OpenRouter model id, normalized like `parseEndpoints`. */
export type ZdrIndex = Map<string, HostEndpoint[]>;

/**
 * Parse the `/endpoints/zdr` payload into strict-ZDR hosts per model id. Pure
 * (unit-tested against captured rows). A row that is not a ZDR endpoint we can
 * read is DROPPED, never guessed: an unparseable host can only make a model
 * less eligible.
 */
export function parseZdrEndpoints(json: unknown): { ok: true; byModel: ZdrIndex } | { ok: false; error: string } {
  const parsed = ZdrResponseSchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: `unexpected /endpoints/zdr shape: ${parsed.error.issues[0]?.message ?? "?"}` };
  const rows = new Map<string, { raw: unknown; slug: string }[]>();
  const retaining = new Set<string>(); // `${model_id} ${slug}` with a non-strict endpoint
  for (const raw of parsed.data.data) {
    const row = ZdrRowSchema.safeParse(raw);
    if (!row.success || !row.data.tag) continue;
    const slug = bareSlug(row.data.tag);
    if (row.data.safety_retention !== false) {
      retaining.add(`${row.data.model_id} ${slug}`);
      continue;
    }
    const list = rows.get(row.data.model_id) ?? [];
    list.push({ raw, slug });
    rows.set(row.data.model_id, list);
  }
  const byModel: ZdrIndex = new Map();
  for (const [modelId, list] of rows) {
    const endpoints = list.filter((r) => !retaining.has(`${modelId} ${r.slug}`)).map((r) => r.raw);
    // Reuses the per-model parser so a ZDR host is the SAME HostEndpoint the
    // routing funnel (`eligibleHosts`) already judges. A model whose rows fail
    // that schema gets no hosts — ineligible, not guessed.
    const one = parseEndpoints({ data: { endpoints } });
    if (one.ok && one.endpoints.length) byModel.set(modelId, one.endpoints);
  }
  return { ok: true, byModel };
}

/** Fetch + parse the ZDR roster. Never throws (`ok:false` carries why). */
export async function fetchZdrEndpoints(
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}
): Promise<ReturnType<typeof parseZdrEndpoints>> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(ZDR_ENDPOINTS_URL, { signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return parseZdrEndpoints(await res.json());
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
