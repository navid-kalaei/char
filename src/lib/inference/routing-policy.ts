// The routing POLICY for managed OpenRouter calls — the ONE place the operator's
// declared `providerPrefs` become the effective `provider` block a request
// carries (docs/operations/provider-selection.md §4; plan 2026-09-06).
//
// Why a policy instead of a hand pin per model: twenty models × twenty hosts
// each cannot be curated by hand, and the two things a pin was buying —
// capability and price safety — are things OpenRouter can enforce per request:
//   • `require_parameters` routes only to hosts that support every parameter
//     the request carries (the seven pinned hosts that silently drop `stop`
//     fall out mechanically);
//   • `max_price` is a HARD ceiling — no host above it may serve, so the
//     cost-plus charge can never exceed PRICE_CEILING_FACTOR × the estimate;
//   • `data_collection: "deny"` keeps prompts off hosts that store or train;
//   • `sort: "latency"` replaces OpenRouter's price-weighted default, which is
//     blind to the 10× latency spread measured at identical price.
// Quality cannot be delegated — that is the nightly host-health sweep, which
// hands this function the hosts it has quarantined (merged into `ignore`).
//
// Everything here is PURE: no db, no env, no fetch. The policy is unconditional
// since the 2026-09-06 cutover (the `CHAR_ROUTING_POLICY` rollout flag is gone).
//
// Measured semantics this encodes (docs/archive/benchmarks/
// openrouter-routing-semantics-2026-09.md): `max_price` is USD per MILLION
// tokens and filters BEFORE `order`; `order` beats `sort`; a `0` penalty counts
// as "specified" under `require_parameters`; a structured request needs
// `structured_outputs` in the host's supported_parameters.

import { MARGIN_TARGET, PRICE_CEILING_FACTOR } from "@/lib/billing/margin-policy";
import type { CatalogPrice } from "@/lib/billing/usage-pricing";
import type { OpenRouterProviderPrefs, OpenRouterRouting } from "@/lib/connection/providers";

/** Policy defaults applied to every managed call that does not override them. */
export const ROUTING_POLICY = {
  requireParameters: true,
  dataCollection: "deny",
  /** Only applied when no `order` is pinned — `order` wins anyway (measured). */
  sort: "latency",
} as const;

/**
 * The request SHAPES the app sends, and the OpenRouter parameter names each one
 * carries — what `require_parameters` will hold a host to. A mirror of what
 * provider.ts actually sends (pinned by routing-policy.test's drift guard),
 * kept here because eligibility is judged in three places (this module,
 * check:catalog, provider:survey) and must use ONE list.
 *
 *   chat        the chat route: streamText with stop strings
 *   text_task   runTask / creator / studio: nonStream text, no stop strings
 *   structured  generateObject: json_schema → the host must list
 *               `structured_outputs` (measured 2026-09-06: DeepInfra, which
 *               lists structured_outputs but not response_format, still served)
 *
 * `reasoning` is added by {@link requestParamsFor} only for a REASONING model:
 * the app sends a `reasoning` field on every disableReasoning /
 * reasoningMaxTokens call, and only a reasoning model's hosts list it — a
 * non-reasoning model must never be held to it.
 * `frequency_penalty` / `presence_penalty` are deliberately ABSENT: the app
 * omits them when 0 (provider.ts), so a non-zero penalty is the operator's
 * choice to narrow the host set.
 */
export const REQUEST_SHAPES = ["chat", "text_task", "structured"] as const;
export type RequestShape = (typeof REQUEST_SHAPES)[number];
export const REQUEST_PARAMS_BY_SHAPE: Record<RequestShape, readonly string[]> = {
  chat: ["temperature", "top_p", "max_tokens", "stop"],
  text_task: ["temperature", "top_p", "max_tokens"],
  structured: ["temperature", "max_tokens", "structured_outputs"],
};

export function requestParamsFor(shape: RequestShape, model: { reasoning?: boolean }): readonly string[] {
  const base = REQUEST_PARAMS_BY_SHAPE[shape];
  return model.reasoning ? [...base, "reasoning"] : base;
}

/** "baseten/fp4" → "baseten". OpenRouter's `ignore` and `only` take provider
 *  slugs; `order` accepts either form. */
export function bareSlug(tagOrSlug: string): string {
  return tagOrSlug.split("/")[0] ?? tagOrSlug;
}

export interface DeriveRoutingInput {
  /** The operator's YAML/DB `providerPrefs` for this backend, if any. */
  declared?: OpenRouterProviderPrefs;
  /** The model's published estimate ($/M per leg) — the basis of `max_price`.
   *  Omitted (or a non-positive leg) ⇒ no ceiling is sent. */
  estimate?: CatalogPrice;
  /** Host slugs the host-health sweep has quarantined for this backend. */
  quarantined?: readonly string[];
}

/**
 * The effective routing for one managed backend: the policy, the declared
 * overrides, the quarantines and the estimate's ceiling. Always defined — a
 * backend that declares nothing gets the policy alone.
 */
export function deriveRouting(input: DeriveRoutingInput): OpenRouterRouting {
  const declared = input.declared;
  const routing: OpenRouterRouting = { ...declared };
  const pinned = new Set([...(declared?.order ?? []), ...(declared?.only ?? [])].map(bareSlug));

  // Quarantines join the operator's denylist — except a host the operator
  // PINNED, which the sweep alerts on instead of silently unpinning.
  const ignore = new Set((declared?.ignore ?? []).map(bareSlug));
  for (const q of input.quarantined ?? []) {
    const slug = bareSlug(q);
    if (!pinned.has(slug)) ignore.add(slug);
  }
  if (ignore.size > 0) routing.ignore = [...ignore];
  else delete routing.ignore;

  // `order` beats `sort` (measured), so a pinned backend sends no sort at all.
  if (routing.order?.length) delete routing.sort;
  else routing.sort ??= ROUTING_POLICY.sort;

  routing.requireParameters ??= ROUTING_POLICY.requireParameters;
  routing.dataCollection ??= ROUTING_POLICY.dataCollection;

  const maxPrice = maxPriceFor(input.estimate);
  if (maxPrice) routing.maxPrice = maxPrice;
  else delete routing.maxPrice;

  return routing;
}

/**
 * The provider price ceiling implied by an estimate: `estimate / MARGIN_TARGET`
 * is the cost the estimate was priced from, × PRICE_CEILING_FACTOR is how far
 * above it a host may drift before we would rather fail the turn than serve it
 * (owner decision 2026-09-06). USD per 1M tokens, 6 dp — OpenRouter compares
 * against per-token prices with ~9 significant digits, so rounding here is
 * cosmetic, never a widening.
 */
export function maxPriceFor(estimate: CatalogPrice | undefined): OpenRouterRouting["maxPrice"] | undefined {
  if (!estimate) return undefined;
  const { inputPerMillion, outputPerMillion } = estimate;
  if (!(inputPerMillion > 0) || !(outputPerMillion > 0)) return undefined;
  const leg = (perMillion: number) => Number(((perMillion / MARGIN_TARGET) * PRICE_CEILING_FACTOR).toFixed(6));
  return { prompt: leg(inputPerMillion), completion: leg(outputPerMillion) };
}

// --- eligibility (deploy gate, survey, sweep) --------------------------------

/** What eligibility needs to know about one serving host — the normalized
 *  shape `openrouter-endpoints.ts` produces from `/api/v1/models/:id/endpoints`. */
export interface HostEndpoint {
  /** "baseten/fp4" — the routable name; a host is listed once per region on
   *  the wire but deduped to one row here. */
  tag: string;
  /** "baseten" — what `ignore`/`only` name. */
  slug: string;
  providerName: string;
  quantization: string | null;
  contextLength: number | null;
  maxCompletionTokens: number | null;
  supportedParameters: readonly string[];
  /** USD per 1M tokens the host will CHARGE at its most expensive time slot,
   *  after its current discount — what `max_price` is compared against on the
   *  worst hour of the day. */
  price: { prompt: number; completion: number } | null;
  /** USD per 1M tokens UNDISCOUNTED at the worst slot — the cost basis the
   *  estimate should be priced from (price-drift.md §5a). */
  listWorst: { prompt: number; completion: number } | null;
  discount: number;
  /** `pricing.overrides` present — the price moves by UTC hour/weekday. */
  timeVarying: boolean;
  uptime30m: number | null;
  uptime1d: number | null;
  latencyP50Ms: number | null;
  latencyP90Ms: number | null;
  throughputP50: number | null;
}

export type IneligibleReason =
  | "ignored"
  | "not_in_only"
  | "not_in_order"
  | "context_too_small"
  | "missing_parameter"
  | "over_max_price";

export interface EligibilityInput {
  shape: RequestShape;
  model: { reasoning?: boolean; contextWindow?: number };
}

/**
 * Which hosts OpenRouter may route to under `routing` for one request shape —
 * the offline twin of its routing funnel. `reasons` names why each excluded
 * host fell out, so a deploy gate can say "3 hosts lack `stop`" instead of
 * "1 eligible".
 */
export function eligibleHosts(
  endpoints: readonly HostEndpoint[],
  routing: OpenRouterRouting | undefined,
  input: EligibilityInput
): { eligible: HostEndpoint[]; reasons: Map<string, IneligibleReason[]> } {
  const ignore = new Set((routing?.ignore ?? []).map(bareSlug));
  const only = routing?.only?.length ? new Set(routing.only.map(bareSlug)) : null;
  const order = routing?.order?.length ? routing.order : null;
  const orderSlugs = order ? new Set(order.map(bareSlug)) : null;
  const closedOrder = order && routing?.allowFallbacks === false;
  // Only a request that SENDS require_parameters is held to its parameter list.
  const required = routing?.requireParameters ? requestParamsFor(input.shape, input.model) : [];
  const declaredCtx = input.model.contextWindow;
  const maxPrice = routing?.maxPrice;

  const eligible: HostEndpoint[] = [];
  const reasons = new Map<string, IneligibleReason[]>();
  for (const h of endpoints) {
    const why: IneligibleReason[] = [];
    if (ignore.has(h.slug)) why.push("ignored");
    if (only && !only.has(h.slug)) why.push("not_in_only");
    // A closed pin narrows to the named hosts; a tag in `order` matches its own
    // tag only, a bare slug matches every quantization of that provider.
    if (closedOrder && orderSlugs && !order.includes(h.tag) && !orderSlugs.has(h.slug)) why.push("not_in_order");
    if (declaredCtx && h.contextLength != null && h.contextLength < declaredCtx) why.push("context_too_small");
    if (required.some((p) => !h.supportedParameters.includes(p))) why.push("missing_parameter");
    if (maxPrice && h.price && (h.price.prompt > maxPrice.prompt || h.price.completion > maxPrice.completion))
      why.push("over_max_price");
    if (why.length) reasons.set(h.tag, why);
    else eligible.push(h);
  }
  return { eligible, reasons };
}

/** Names in `order`/`only` that are not endpoints of this model — a "dead pin"
 *  OpenRouter drops silently (`char-glm` → `sail-research`, 2026-09-06 audit). */
export function deadPins(endpoints: readonly HostEndpoint[], routing: OpenRouterRouting | undefined): string[] {
  const tags = new Set(endpoints.map((h) => h.tag));
  const slugs = new Set(endpoints.map((h) => h.slug));
  return [...(routing?.order ?? []), ...(routing?.only ?? [])].filter((name) => !tags.has(name) && !slugs.has(bareSlug(name)));
}

/**
 * The market cost basis a model's ESTIMATE should be priced from: the per-leg
 * MAX of the undiscounted, worst-time-slot list rates of the k cheapest
 * eligible PROVIDERS — so at least k providers sit under the ceiling that
 * estimate implies (max_price = estimate / MARGIN_TARGET × PRICE_CEILING_FACTOR)
 * on BOTH legs, at every hour of the day. Judged with the routing's `maxPrice`
 * REMOVED: the basis must see the roster the estimate will be applied to, not
 * the one the old estimate already excluded. Null when no host is eligible or
 * none carries a price. `host` is the k-th provider's cheapest tag (the label
 * alerts print). Shared by `provider:survey` (the human read) and the nightly
 * cost refresh.
 *
 * Providers, not tags: two tags of one provider share one capacity pool, and a
 * per-leg max, not one host's pair: a host cheap on input but dear on output is
 * not "under" an input-ranked ceiling. Both holes at once priced char-deep-0813
 * so only Sail Research fit under max_price, and a Sail 429 had no fallback
 * (2026-10-25).
 */
export function costBasisFromRoster(
  endpoints: readonly HostEndpoint[],
  routing: OpenRouterRouting | undefined,
  input: EligibilityInput,
  k: number
): { host: HostEndpoint; cost: CatalogPrice; k: number; eligible: HostEndpoint[] } | null {
  const open = routing ? { ...routing, maxPrice: undefined } : undefined;
  const { eligible } = eligibleHosts(endpoints, open, input);
  // ponytail: ranked by the unweighted leg sum, not a token-mix blend — re-weight if a model's turns are lopsided enough to matter.
  const blended = (h: HostEndpoint) => (h.listWorst?.prompt ?? 0) + (h.listWorst?.completion ?? 0);
  const providers = new Map<string, HostEndpoint>();
  for (const h of eligible.filter((e) => e.listWorst).sort((a, b) => blended(a) - blended(b))) {
    if (!providers.has(h.slug)) providers.set(h.slug, h);
  }
  const cheapest = [...providers.values()].slice(0, Math.max(1, Math.floor(k)));
  const host = cheapest.at(-1);
  if (!host) return null;
  const cost = {
    inputPerMillion: Math.max(...cheapest.map((h) => h.listWorst?.prompt ?? 0)),
    outputPerMillion: Math.max(...cheapest.map((h) => h.listWorst?.completion ?? 0)),
  };
  return { host, cost, k: cheapest.length, eligible };
}

// --- private chats: zero-data-retention eligibility --------------------------

/** What eligibility reads off a catalog backend / model (structural, so the
 *  .mjs scripts can pass YAML rows). */
interface ZdrBackend {
  model: string;
  routing?: OpenRouterRouting;
}

/**
 * The strict-ZDR hosts (`zdrByModel`, from openrouter-endpoints.ts
 * `parseZdrEndpoints`) a CHAT turn on this backend can still reach under its
 * EFFECTIVE routing — the same funnel `eligibleHosts` models for the public
 * roster, so an `only`/closed `order`/`ignore`/quarantine/`max_price`/
 * missing-`stop` exclusion removes a ZDR host here too.
 */
export function zdrHostsForBackend(
  zdrByModel: ReadonlyMap<string, readonly HostEndpoint[]>,
  backend: ZdrBackend,
  model: EligibilityInput["model"]
): HostEndpoint[] {
  return eligibleHosts(zdrByModel.get(backend.model) ?? [], backend.routing, { shape: "chat", model }).eligible;
}

/**
 * A managed model is usable in a private chat iff at least one of its
 * OpenRouter backends keeps a strict-ZDR host inside its effective routing.
 * A private turn sends `zdr: true` and skips non-OpenRouter backends, so a
 * backend that fails this simply 404s (routing miss) and the loop fails over.
 * `zdrByModel === null` (the roster could not be loaded) ⇒ false: FAIL CLOSED.
 */
export function privateEligibleWith<B extends ZdrBackend>(
  model: EligibilityInput["model"] & { backends: readonly B[] },
  zdrByModel: ReadonlyMap<string, readonly HostEndpoint[]> | null,
  isOpenRouterBackend: (backend: B) => boolean
): boolean {
  if (!zdrByModel) return false;
  return model.backends.some((b) => isOpenRouterBackend(b) && zdrHostsForBackend(zdrByModel, b, model).length > 0);
}
