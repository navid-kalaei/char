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
