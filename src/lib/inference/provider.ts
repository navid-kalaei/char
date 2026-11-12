import {
  streamText,
  generateObject,
  generateText,
  NoObjectGeneratedError,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type ProviderMetadata,
  type TextStreamPart,
  type ToolSet,
} from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { z } from "zod";
import type { ConnectionSettings } from "@/lib/settings/settings";
import {
  parseModels,
  type GeneratePayload,
  type ModelInfo,
  type WireMessage,
} from "@/lib/connection/connection";
import { getProvider, type OpenRouterRouting } from "@/lib/connection/providers";
import { bareSlug, deriveRouting } from "@/lib/inference/routing-policy";
import { assertNever } from "@/lib/utils";
import { assertByokUrl, checkByokUrl, SsrfError } from "@/lib/ssrf";
import { normalizeFinishReason, type FinishReason } from "@/lib/inference/finish-reason";
import type { ProviderUsage } from "@/lib/inference/sse";

/**
 * Inference seam — direct-to-provider chat completions via the Vercel AI SDK.
 *
 * Calls the provider directly and emits an OpenAI-format SSE byte stream, so the
 * chat route's consumer (the `data:`-line reader, `extractDeltaText` /
 * `extractUsage`, FINAL/ERROR markers, drain-to-persist, the failover `resp.ok`
 * check) treats it exactly like the OpenAI-compatible upstream it expects. The
 * orchestration (failover loop, wallet reserve/settle, metering) lives in the
 * chat route; this module is just the innermost generate call.
 */

/**
 * Resolve the OpenAI-compatible base URL for a source — the SINGLE base-URL seam
 * (there is no separate map; the static default lives on `ProviderDef.baseUrl`).
 * Precedence, matching the old buildModel/modelsBaseUrl logic:
 *   1. reverse-proxy override (any proxyable source), else
 *   2. `custom` → the user's customUrl, else
 *   3. `workers_ai` → built from the Cloudflare account id, else
 *   4. the provider's static `baseUrl`.
 * Returns null when the source is unknown or has no base (e.g. claude/azure) and
 * no override applies. Pure + exported so the base-URL table test can assert every
 * provider routes to the RIGHT host with no live provider — the assertion that
 * would have caught moonshot (→ api.openai.com) and azure.
 */
export function resolveBaseUrl(
  source: string,
  r: { reverseProxy?: string; customUrl?: string; workersAiAccountId?: string }
): string | null {
  const proxy = r.reverseProxy?.trim();
  if (proxy) return proxy;
  if (source === "custom") {
    const url = r.customUrl?.trim();
    return url || null;
  }
  if (source === "workers_ai") {
    const acct = r.workersAiAccountId?.trim();
    return acct ? `https://api.cloudflare.com/client/v4/accounts/${acct}/ai/v1` : null;
  }
  return getProvider(source)?.baseUrl ?? null;
}

/** A normalized streaming part — the only shape the SSE writer consumes. */
export type GenPart =
  | { type: "text"; text: string }
  | ({ type: "usage" } & ProviderUsage)
  | { type: "finish"; finishReason: FinishReason }
  | { type: "error"; status: number; message: string };

// GeneratePayload is declared in connection.ts — the module that BUILDS the body
// — so `buildGenerateBody` returns it directly instead of widening to
// `Record<string, unknown>` and having every entry point here cast it back.
export type { GeneratePayload };

/**
 * Build the AI SDK language model for one source + key + routing. Switches on the
 * provider's `sdk` (an exhaustive `assertNever`), so a new provider with an
 * unhandled sdk is a COMPILE error — never the old silent fall-through to
 * api.openai.com. An unknown source (not in the catalog) throws LOUD too.
 */

export interface BuildModelOptions {
  /**
   * This call runs on OUR catalog credential (managed inference), not a user's
   * own key. Managed calls carry the routing policy (routing-policy.ts); BYOK
   * calls must NOT — a user's own OpenRouter account is theirs to route, and
   * silently constraining it could make their key fail on a model the policy's
   * hosts don't serve, or move their spend without their say.
   * Opt-in per call site, so the default is always the safe one.
   */
  managed?: boolean;
  /**
   * The backend's EFFECTIVE OpenRouter routing (`CharBackend.routing` — the
   * catalog's declared `providerPrefs` after `deriveRouting()` has applied the
   * routing policy, merged quarantines and derived the price ceiling).
   * Backend-scoped because a host order tuned for one model is meaningless for
   * another (the prototype's global `text_provider_order` had to be dropped to
   * deny-only the moment a second model appeared). Ignored on BYOK and
   * non-OpenRouter calls. A managed call that passes none gets the policy alone.
   */
  routing?: OpenRouterRouting;
  /**
   * Ask the provider NOT to spend reasoning tokens on this call (OpenRouter only
   * — other SDKs ignore it).
   *
   * For a SHORT, schema-bound answer, a thinking model's chain of thought is
   * billed as completion and eats the output cap before the JSON is finished.
   * Measured 2026-08-12 on glm-5.2 with the creator's suggestion task: thinking
   * on, 900+ completion tokens and 2 of 3 cards truncated mid-object; thinking
   * off, 3 of 3 in ~125 tokens, cheaper AND better. Off by default — this is
   * opt-in per call site, never a global change to how chat runs.
   */
  disableReasoning?: boolean;
  /**
   * Ask the provider to bound its hidden thinking at this many tokens
   * (OpenRouter `reasoning.max_tokens`; other SDKs ignore it). The chat path's
   * reply-cap partition (reply-cap.ts `reasoningBudget`). A NUDGE, not a cap:
   * measured 2026-09-05 on DeepSeek V4 Pro, a bound of 100 still produced
   * 220–625 thinking tokens, `effort` low/high changed nothing, and sending both
   * is a 400. Where thinking must actually stop eating the reply budget the
   * answer is `disableReasoning` (catalog `reasoningInChat: false` → the chat
   * route sets it). Ignored when `disableReasoning` is set; 0/undefined sends
   * nothing.
   */
  reasoningMaxTokens?: number;
  /**
   * A PRIVATE chat turn (private-chat.ts): the provider slugs that are STRICT
   * zero-data-retention hosts for this backend (private-inference.ts
   * `strictZdrSlugs`). The block gains `zdr: true` AND `only` narrowed to these
   * (∩ the routing's own `only`, minus its `ignore`) — `zdr: true` alone also
   * admits Safety-Retention hosts unless the OpenRouter ACCOUNT is set to
   * "ZDR only", which code cannot prove; `only` makes the request itself
   * unservable by anything else. An empty result THROWS: never send.
   * MANAGED calls only — a BYOK key is the user's to route and is never
   * pinned. Read only through {@link providerBlockFor}.
   */
  zdrOnly?: readonly string[];
}

/** The wire shape of OpenRouter's `provider` request block — exactly the subset
 *  of @openrouter/ai-sdk-provider's `provider` setting we ever send. */
export interface OpenRouterProviderBlock {
  order?: string[];
  only?: string[];
  ignore?: string[];
  quantizations?: string[];
  sort?: OpenRouterRouting["sort"];
  require_parameters?: boolean;
  data_collection?: OpenRouterRouting["dataCollection"];
  zdr?: boolean;
  max_price?: { prompt: number; completion: number };
  allow_fallbacks: boolean;
}

/**
 * Our routing → OpenRouter's `provider` block. Pure and exported so the field
 * mapping is unit-tested by value (test:inference) — before this the mapping
 * lived inline in {@link buildModel}, where nothing asserted that a catalog
 * `ignore` really became a wire `ignore`. Every field is copied only when set;
 * `allow_fallbacks` always rides (default true — a pin without fallbacks is an
 * availability risk, and OpenRouter's own default agrees).
 */
export function toOpenRouterProviderBlock(routing: OpenRouterRouting): OpenRouterProviderBlock {
  return {
    ...(routing.order?.length ? { order: routing.order } : {}),
    ...(routing.only?.length ? { only: routing.only } : {}),
    ...(routing.ignore?.length ? { ignore: routing.ignore } : {}),
    ...(routing.quantizations?.length ? { quantizations: routing.quantizations } : {}),
    ...(routing.sort ? { sort: routing.sort } : {}),
    ...(routing.requireParameters !== undefined ? { require_parameters: routing.requireParameters } : {}),
    ...(routing.dataCollection ? { data_collection: routing.dataCollection } : {}),
    ...(routing.zdr !== undefined ? { zdr: routing.zdr } : {}),
    ...(routing.maxPrice ? { max_price: { ...routing.maxPrice } } : {}),
    allow_fallbacks: routing.allowFallbacks ?? true,
  };
}

/**
 * The block a MANAGED call sends: the backend's routing when the caller has it,
 * otherwise the policy alone. Exported for the wire-mapping test.
 */
export function managedProviderBlock(
  routing: OpenRouterRouting | undefined,
  opts: { zdrOnly?: readonly string[] } = {},
): OpenRouterProviderBlock {
  const effective = routing ?? deriveRouting({});
  if (opts.zdrOnly === undefined) return toOpenRouterProviderBlock(effective);
  return toOpenRouterProviderBlock({ ...effective, zdr: true, only: privateOnly(effective, opts.zdrOnly) });
}

/** Thrown instead of building a private block that would admit any host. */
export class PrivateRoutingError extends Error {
  constructor() {
    super("private turn: no strict zero-data-retention host inside this routing");
    this.name = "PrivateRoutingError";
  }
}

/** The strict-ZDR slugs, intersected with the routing's own `only` and minus
 *  its `ignore`. Never empty: an empty `only` is OMITTED on the wire
 *  (`toOpenRouterProviderBlock`), i.e. "any host" — so empty throws. */
function privateOnly(routing: OpenRouterRouting, strict: readonly string[]): string[] {
  const ignore = new Set((routing.ignore ?? []).map(bareSlug));
  const within = routing.only?.length ? new Set(routing.only.map(bareSlug)) : null;
  const only = [...new Set(strict.map(bareSlug))].filter((s) => !ignore.has(s) && (!within || within.has(s)));
  if (only.length === 0) throw new PrivateRoutingError();
  return only;
}

/**
 * THE `provider` block one call sends, or null when it sends none (BYOK). The
 * single computation: `buildModel` sends exactly this, and the chat route's
 * fake-inference observer (chat-inference.ts `providerBlock`) reports exactly
 * this — so a leak suite asserting `zdr: true` reads the real decision, not a
 * parallel one.
 */
export function providerBlockFor(opts: BuildModelOptions | undefined): OpenRouterProviderBlock | null {
  return opts?.managed ? managedProviderBlock(opts.routing, { zdrOnly: opts.zdrOnly }) : null;
}

/**
 * The only part of a `GeneratePayload` that routing reads — DERIVED from it
 * (rule 11) so the two can't drift. Taking the whole payload forced every
 * caller (and every test) to invent a `messages` array that this function
 * never looks at.
 */
export type ModelRouting = Pick<
  GeneratePayload,
  "reverse_proxy" | "custom_url" | "proxy_password" | "workers_ai_account_id"
>;

/** The base-URL override a USER may have typed — a reverse proxy, or the custom
 *  source's endpoint. Empty when the call runs on the provider's static host. */
export function userBaseUrlOverride(
  source: string,
  p: Pick<ModelRouting, "reverse_proxy" | "custom_url">,
): string {
  return p.reverse_proxy?.trim() || (source === "custom" ? p.custom_url?.trim() : "") || "";
}

/**
 * The BYOK SSRF gate (async — resolves DNS, so a public hostname that points
 * inward is caught too). MANAGED calls skip it: the catalog credential is
 * operator-configured and may legitimately sit on a private host. Everything
 * else is a user-typed URL the server is about to fetch. Throws SsrfError.
 */
async function assertByokRouting(
  source: string,
  p: Pick<ModelRouting, "reverse_proxy" | "custom_url">,
  opts: BuildModelOptions | undefined,
): Promise<void> {
  if (opts?.managed) return;
  const override = userBaseUrlOverride(source, p);
  if (!override) return;
  const checked = await assertByokUrl(override);
  if ("error" in checked) throw new SsrfError(checked.error);
}

export function buildModel(
  source: string,
  modelId: string,
  apiKey: string | null,
  p: ModelRouting,
  opts?: BuildModelOptions,
): LanguageModel {
  const provider = getProvider(source);
  if (!provider) throw new Error(`unknown inference provider: ${source}`);

  // A reverse proxy (or the custom source) replaces the upstream base URL; its
  // password, when set, is the bearer the proxy expects instead of a provider key.
  const proxyUrl = userBaseUrlOverride(source, p);
  // Sync half of the BYOK SSRF gate (literal private hosts) so a direct caller
  // can't skip it; the async callers below ALSO resolve DNS first.
  if (proxyUrl && !opts?.managed) {
    const checked = checkByokUrl(proxyUrl);
    if ("error" in checked) throw new SsrfError(checked.error);
  }
  const key = (proxyUrl && p.proxy_password) ? p.proxy_password : apiKey ?? "";

  switch (provider.sdk) {
    case "openrouter": {
      const block = providerBlockFor(opts);
      // `usage: { include: true }` turns on OpenRouter's usage accounting so its
      // billed cost rides back in providerMetadata.openrouter.usage.cost (captured
      // below). All AI SDK v3 providers now share the LanguageModelV3 spec, so the
      // historical `as unknown` cast this branch used to need is gone.
      return createOpenRouter({ apiKey: key }).chat(modelId, {
        usage: { include: true },
        // P5: constrain the serving host — MANAGED calls only (see
        // BuildModelOptions.managed). The backend's effective routing replaces
        // the global pin for this attempt.
        ...(block ? { provider: block } : {}),
        // `effort: "none"` rides along because the provider's type requires one of
        // effort/max_tokens beside `enabled`; both halves say the same thing.
        ...(opts?.disableReasoning
          ? { reasoning: { enabled: false, effort: "none" as const } }
          : opts?.reasoningMaxTokens && opts.reasoningMaxTokens > 0
            ? { reasoning: { max_tokens: Math.floor(opts.reasoningMaxTokens) } }
            : {}),
      });
    }
    case "anthropic":
      return createAnthropic({ apiKey: key, ...(proxyUrl ? { baseURL: proxyUrl } : {}) })(modelId);
    case "openai-compat": {
      // openai + deepseek/xai/groq/mistral/perplexity/gemini-compat/cohere-compat/
      // moonshot/fireworks/…/custom/workers_ai/reverse-proxied. `.chat()` pins the
      // Chat Completions API: the bare `openai(id)` callable now defaults to the
      // Responses API (/responses), which third-party OpenAI-compatible endpoints
      // don't implement — they only speak /chat/completions.
      const baseURL = resolveBaseUrl(source, {
        reverseProxy: p.reverse_proxy,
        customUrl: p.custom_url,
        workersAiAccountId: p.workers_ai_account_id,
      });
      const openai = createOpenAI({ apiKey: key, ...(baseURL ? { baseURL } : {}) });
      return openai.chat(modelId);
    }
    case "azure":
      // Azure OpenAI's deployment-in-path + ?api-version= + api-key-header shape
      // can't be expressed via createOpenAI's baseURL, and @ai-sdk/azure isn't a
      // dependency. Fail LOUD (surfaces as a classified upstream error) rather than
      // silently mis-routing the call to api.openai.com with the wrong host+key.
      throw new Error("Azure OpenAI native inference is not wired yet");
    default:
      return assertNever(provider.sdk);
  }
}

/** Map an AI SDK / provider error to an HTTP-ish status so the route can classify + fail over. */
function errorStatus(err: unknown): number {
  if (err instanceof SsrfError) return 400; // the user's URL, not the provider, is at fault
  const e = err as { statusCode?: number; status?: number; name?: string };
  if (typeof e?.statusCode === "number") return e.statusCode;
  if (typeof e?.status === "number") return e.status;
  return 502;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return "inference error";
  }
}

/**
 * Drive the AI SDK and yield normalized parts. Pre-stream provider errors (bad
 * key, rate limit) and mid-stream errors both surface as an `error` part;
 * `streamNativeGenerate` decides which become a non-ok Response (failover) vs an
 * inline SSE error chunk (terminal mid-stream), matching ST's behavior.
 */
async function* generateParts(
  connection: ConnectionSettings,
  payload: GeneratePayload,
  apiKey: string | null,
  signal?: AbortSignal,
  opts?: BuildModelOptions
): AsyncGenerator<GenPart> {
  const source = payload.chat_completion_source ?? connection.source;
  const modelId = payload.model ?? connection.model;
  const isAnthropic = source === "claude";
  let model: LanguageModel;
  try {
    await assertByokRouting(source, payload, opts);
    model = buildModel(source, modelId, apiKey, payload, opts);
  } catch (err) {
    yield { type: "error", status: errorStatus(err), message: errorMessage(err) };
    return;
  }

  const result = streamText({
    model,
    // System messages ride INSIDE `messages` deliberately: roles are assigned
    // server-side only (clients send text, never roles), and the composer places
    // system messages mid-history (depth prompts, ST parity) — which the leading
    // `system` option cannot express. This acknowledges that and silences the
    // SDK's injection warning, which targets client-built message arrays.
    allowSystemInMessages: true,
    messages: payload.messages,
    temperature: payload.temperature,
    maxOutputTokens: payload.max_tokens,
    topP: payload.top_p,
    // Anthropic rejects frequency/presence penalties — only send to OpenAI-style
    // sources, and only when NON-ZERO: 0 is the provider default, and under
    // OpenRouter's `require_parameters` a `0` still counts as "specified"
    // (measured 2026-09-06), which would exclude every host that doesn't list
    // the penalty for a value that changes nothing.
    ...(isAnthropic
      ? {}
      : {
          ...(payload.frequency_penalty ? { frequencyPenalty: payload.frequency_penalty } : {}),
          ...(payload.presence_penalty ? { presencePenalty: payload.presence_penalty } : {}),
        }),
    ...(payload.stop && payload.stop.length ? { stopSequences: payload.stop } : {}),
    abortSignal: signal,
  });

  yield* fullStreamToParts(result.fullStream);
}

/**
 * OpenRouter rides its own billed cost + reasoning-token breakdown back inside the
 * AI SDK's `providerMetadata` (an untyped `Record<string, JSONValue>` that carries
 * EVERY provider's metadata, so other keys are expected and tolerated). This
 * `safeParse` replaces a raw `as { openrouter?: {...} }` cast: if OpenRouter ever
 * changes the nesting/shape, the parse fails and we degrade to `{ cost: null }`
 * (→ the caller's token-estimate fallback) instead of silently reading a wrong or
 * `undefined` cost off a mis-shaped object. This is a BILLING boundary — keep the
 * `safeParse`; do NOT re-inline the cast. The leaf numeric guards (Number.isFinite,
 * `>= 0`) stay at the call sites; this only validates that the nesting is intact.
 */
const OpenRouterUsageSchema = z
  .object({
    openrouter: z
      .object({
        /** The host that ACTUALLY served this call (P5). Present on both the
         *  streaming and non-streaming paths of @openrouter/ai-sdk-provider
         *  (verified against v2.9.1 dist: `openrouterMetadata.provider`). With
         *  `allow_fallbacks: true` the pin is a preference, so this is the only
         *  way "we quietly ran on the fallback for three weeks" becomes visible. */
        provider: z.string().optional(),
        usage: z
          .object({
            cost: z.number().optional(),
            completion_tokens_details: z
              .object({ reasoning_tokens: z.number().optional() })
              .loose()
              .optional(),
          })
          .loose()
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

/** Read OpenRouter's billed cost + reasoning tokens out of provider metadata.
 *  `cost` is fully guarded (finite, `>= 0`, else null → estimate fallback);
 *  `reasoningTokens` is returned raw-but-type-checked (finite number, else
 *  undefined) so the streaming caller can keep its `?? sdkUsage ?? 0` precedence
 *  chain byte-identical. A shape-drift / missing metadata degrades both to
 *  null/undefined — never a throw. */
function parseOpenRouterUsage(meta: unknown): {
  cost: number | null;
  reasoningTokens: number | undefined;
  servedHost: string | null;
} {
  const parsed = OpenRouterUsageSchema.safeParse(meta);
  const or = parsed.success ? parsed.data.openrouter : undefined;
  const usage = or?.usage;
  const rawCost = usage?.cost;
  const rawReasoning = usage?.completion_tokens_details?.reasoning_tokens;
  const host = or?.provider?.trim();
  return {
    cost: typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : null,
    reasoningTokens: typeof rawReasoning === "number" && Number.isFinite(rawReasoning) ? rawReasoning : undefined,
    servedHost: host ? host : null,
  };
}

/**
 * Translate the AI SDK `fullStream` into our normalized {@link GenPart} stream —
 * the single point that knows the SDK's part shapes, so the rest of the module
 * (and the chat route) is insulated from SDK version churn. Exported so it can be
 * unit-tested against a mock model with no live provider (see test:inference).
 */
export async function* fullStreamToParts<T extends ToolSet>(
  fullStream: AsyncIterable<TextStreamPart<T>>
): AsyncGenerator<GenPart> {
  try {
    for await (const part of fullStream) {
      if (part.type === "text-delta") {
        if (part.text) yield { type: "text", text: part.text };
      } else if (part.type === "finish-step") {
        // `finish-step` (not the top-level `finish`) carries both per-call usage and
        // providerMetadata; we run single-step generations, so it fires exactly once.
        const u = part.usage;
        // OpenRouter surfaces its own billed cost AND a reasoning-token breakdown
        // via provider metadata; capture both verbatim when present (exact). For
        // reasoning models, reasoning_tokens is the subset of completion tokens
        // spent "thinking" (billed at the output rate). Else leave null/0. The
        // safeParse (parseOpenRouterUsage) validates the nesting so a shape drift
        // degrades cost→null rather than reading a wrong value off a bad cast.
        const { cost, reasoningTokens: orReasoning, servedHost } = parseOpenRouterUsage(part.providerMetadata);
        const reasoning =
          orReasoning ??
          (u as { reasoningTokens?: number } | undefined)?.reasoningTokens ??
          0;
        // Cache reads are SDK-normalized (audit C1): the OpenRouter provider maps
        // prompt_tokens_details.cached_tokens and the Anthropic provider maps
        // cache_read_input_tokens into the same inputTokenDetails field.
        const cacheRead = u?.inputTokenDetails?.cacheReadTokens;
        yield {
          type: "usage",
          promptTokens: Number.isFinite(u?.inputTokens) ? (u.inputTokens as number) : 0,
          completionTokens: Number.isFinite(u?.outputTokens) ? (u.outputTokens as number) : 0,
          reasoningTokens: typeof reasoning === "number" && Number.isFinite(reasoning) && reasoning > 0 ? reasoning : 0,
          cachedTokens: typeof cacheRead === "number" && Number.isFinite(cacheRead) && cacheRead > 0 ? cacheRead : 0,
          costUsd: cost,
          servedHost,
        };
        // The provider's stop reason (audit S1). It used to be dropped here, so
        // `partsToJsonResponse` built a body with NO `finish_reason` — making a
        // `content_filter` refusal and a `length` truncation indistinguishable
        // from a clean empty completion for every non-streaming caller. That is
        // the entire refusal signal the summariser's escalation router and
        // entity-extraction's `classifyExtraction` key off.
        yield { type: "finish", finishReason: normalizeFinishReason(part.finishReason) };
      } else if (part.type === "error") {
        yield { type: "error", status: errorStatus(part.error), message: errorMessage(part.error) };
      } else if (part.type === "abort") {
        // An aborted generation (our AbortSignal.timeout budget, #22) ends the
        // stream WITHOUT an error part. Ignoring it made an abort indistinguishable
        // from a successful EMPTY completion — partsToJsonResponse would return
        // 200 with content "", and callers would treat that as a real answer. That
        // is how a hung summariser silently advanced summarisedThrough over an
        // empty summary and billed the user for it (caught by
        // test:summariser-hang). Surface it as the failure it is; 504 because the
        // upstream ran out of time.
        yield { type: "error", status: 504, message: "Upstream generation timed out" };
      }
    }
  } catch (err) {
    yield { type: "error", status: errorStatus(err), message: errorMessage(err) };
  }
}

// ── OpenAI-format SSE synthesis (matches what the chat route's reader expects) ──
const enc = new TextEncoder();
const sse = (obj: unknown) => enc.encode(`data: ${JSON.stringify(obj)}\n\n`);

/**
 * Turn a part stream into an OpenAI-format SSE `Response`, preserving ST's
 * failover contract: if an error arrives BEFORE any text, return a non-ok
 * Response (the route fails over / classifies). Once text has streamed, an error
 * is emitted as an inline `{"error":...}` chunk (terminal mid-stream, as ST does).
 *
 * Exposed for unit testing with a mock part stream (no real provider needed).
 */
export async function partsToSseResponse(parts: AsyncGenerator<GenPart>): Promise<Response> {
  const first = await parts.next();

  // Pre-stream error → non-ok Response so the route's `!resp.ok` branch handles it.
  if (!first.done && first.value.type === "error") {
    const e = first.value;
    return new Response(JSON.stringify({ error: { message: e.message } }), {
      status: e.status && e.status >= 400 ? e.status : 502,
      headers: { "content-type": "application/json" },
    });
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (part: GenPart) => {
        if (part.type === "text") {
          controller.enqueue(sse({ choices: [{ delta: { content: part.text } }] }));
        } else if (part.type === "usage") {
          controller.enqueue(
            sse({
              choices: [],
              usage: {
                prompt_tokens: part.promptTokens,
                completion_tokens: part.completionTokens,
                total_tokens: part.promptTokens + part.completionTokens,
                ...(part.reasoningTokens ? { completion_tokens_details: { reasoning_tokens: part.reasoningTokens } } : {}),
                ...(part.cachedTokens ? { prompt_tokens_details: { cached_tokens: part.cachedTokens } } : {}),
                ...(part.costUsd !== null ? { cost: part.costUsd } : {}),
                ...(part.servedHost !== null ? { provider: part.servedHost } : {}),
              },
            })
          );
        } else if (part.type === "error") {
          // Mid-stream error (text already sent) → inline error chunk, as ST does.
          controller.enqueue(sse({ error: { message: part.message } }));
        } else if (part.type === "finish") {
          // The stop reason, OpenAI-shaped, on an empty delta. Until 2026-09-05 this
          // was deliberately dropped ("the reader has no finish_reason consumer"),
          // which blinded the chat route to the two failures it now has to tell
          // apart: `length` (the reply was cut at the cap — the half-finished-reply
          // bug) and `content_filter` (a refusal, which the empty-stream retry must
          // NOT re-run). The empty delta is inert to parseSseStream (no text event),
          // so the wire is unchanged for everything that ignores the field.
          controller.enqueue(sse({ choices: [{ delta: {}, finish_reason: part.finishReason }] }));
        }
      };
      if (!first.done) write(first.value);
      try {
        for await (const part of parts) write(part);
      } catch {
        controller.enqueue(sse({ error: { message: "stream interrupted" } }));
      }
      controller.enqueue(enc.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

/**
 * Streaming generate — returns a Response with an OpenAI-format SSE body. Used by
 * the chat route's two generate call sites (managed + BYOK).
 */
export async function streamNativeGenerate(
  connection: ConnectionSettings,
  payload: GeneratePayload,
  apiKey: string | null,
  signal?: AbortSignal,
  opts?: BuildModelOptions
): Promise<Response> {
  return partsToSseResponse(generateParts(connection, payload, apiKey, signal, opts));
}

/**
 * Non-streaming generate — accumulates the part stream into an OpenAI-shaped JSON
 * `Response` (`{choices:[{message:{content}}], usage}`). Used by the summariser,
 * card moderation, and the connection-test probe.
 *
 * `onText` (optional) fires per text delta as it arrives from the provider —
 * the upstream call streams either way (generateParts uses streamText); this
 * merely lets a caller observe the accumulation live (studio turn streaming).
 */
export async function partsToJsonResponse(
  parts: AsyncGenerator<GenPart>,
  onText?: (delta: string) => void,
): Promise<Response> {
  let text = "";
  let usage: ProviderUsage | null = null;
  let finishReason: FinishReason | null = null;
  let firstError: { status: number; message: string } | null = null;
  for await (const part of parts) {
    if (part.type === "text") {
      text += part.text;
      onText?.(part.text);
    } else if (part.type === "usage") usage = part;
    else if (part.type === "finish") finishReason = part.finishReason;
    else if (part.type === "error" && !firstError) firstError = part;
  }
  if (firstError && !text) {
    return new Response(JSON.stringify({ error: { message: firstError.message } }), {
      status: firstError.status >= 400 ? firstError.status : 502,
      headers: { "content-type": "application/json" },
    });
  }
  const json = {
    // `finish_reason` is the OpenAI-shaped field every non-streaming consumer
    // already reads (readFinishReason / the summariser). Omitted when the
    // provider never reported one — absent normalizes to "other", the safe
    // default that behaves like "stop".
    choices: [{ message: { content: text }, ...(finishReason ? { finish_reason: finishReason } : {}) }],
    ...(usage
      ? {
          usage: {
            prompt_tokens: usage.promptTokens,
            completion_tokens: usage.completionTokens,
            total_tokens: usage.promptTokens + usage.completionTokens,
            ...(usage.reasoningTokens ? { completion_tokens_details: { reasoning_tokens: usage.reasoningTokens } } : {}),
            ...(usage.costUsd !== null ? { cost: usage.costUsd } : {}),
            ...(usage.servedHost !== null ? { provider: usage.servedHost } : {}),
          },
        }
      : {}),
  };
  return new Response(JSON.stringify(json), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

export async function nonStreamNativeGenerate(
  connection: ConnectionSettings,
  payload: GeneratePayload,
  apiKey: string | null,
  signal?: AbortSignal,
  opts?: BuildModelOptions,
  onText?: (delta: string) => void
): Promise<Response> {
  return partsToJsonResponse(generateParts(connection, payload, apiKey, signal, opts), onText);
}

// ── Structured output (memory extractor, Concern 1) ─────────────────────────

/** Normalized structured-generate result. `finishReason` is the canonical {@link
 *  FinishReason} the free-text path's `readFinishReason` also emits, so
 *  entity-extraction's `classifyExtraction` branches identically whichever path
 *  produced it. `object` is null on a filtered/failed generation (finishReason then
 *  carries the why). */
interface StructuredGenerateResult<T> {
  object: T | null;
  finishReason: FinishReason;
  promptTokens: number;
  completionTokens: number;
  /** True when the provider reported real token usage (else the fields are 0). */
  hasProviderUsage: boolean;
  costUsd: number | null;
  /** Best-effort JSON text (for a tokenizer estimate when usage is absent). */
  text: string;
  /** Wall-clock call time — usage_event.generation_duration_ms for task calls. */
  durationMs: number;
  /** The OpenRouter host that actually served (providerMetadata), null elsewhere —
   *  the structured-path twin of the streaming path's `servedHost` capture, so a
   *  latency measurement can tell a pin that held from one that fell back. */
  servedHost: string | null;
}

/** OpenRouter surfaces its OWN billed cost via provider metadata (same as the
 *  streaming path); capture it verbatim when present, else null. Shares the
 *  {@link parseOpenRouterUsage} safeParse so a shape drift degrades cost→null
 *  (→ token-estimate fallback) here too — never a wrong value off a raw cast. */
function readOpenRouterCost(meta: ProviderMetadata | undefined): number | null {
  return parseOpenRouterUsage(meta).cost;
}

function usageTokens(u: LanguageModelUsage | undefined): { prompt: number; completion: number; ok: boolean } {
  const prompt = Number.isFinite(u?.inputTokens) ? (u?.inputTokens ?? 0) : 0;
  const completion = Number.isFinite(u?.outputTokens) ? (u?.outputTokens ?? 0) : 0;
  return { prompt, completion, ok: prompt > 0 || completion > 0 };
}

/** Test-only injected model for {@link structuredGenerate} — see `__setTestStructuredModel`. */
let __testStructuredModel: LanguageModel | null = null;
/**
 * Inject (or clear, with `null`) a mock `LanguageModel` that {@link structuredGenerate}
 * will use in place of a real provider model. NO-OP in production — the only way to
 * reach the real `generateObject` from `extractEntities` in a test without a live
 * provider or the CHAR_FAKE_EXTRACTION short-circuit. Reset to `null` after use.
 */
export function __setTestStructuredModel(model: LanguageModel | null): void {
  if (process.env.NODE_ENV === "production") return;
  __testStructuredModel = model;
}

/**
 * Force provider STRUCTURED OUTPUT for one non-stream generation. Routes through
 * the SAME `buildModel` (source/proxy/key resolution) the streaming path uses, so
 * a managed backend or a BYOK reverse proxy behaves identically — then calls the
 * AI SDK `generateObject`, which selects the wire format per provider: OpenAI →
 * `response_format: { type: "json_schema", strict: true }`, Anthropic → a single
 * forced tool call, OpenRouter → its structured-outputs passthrough. We let the
 * SDK choose rather than hand-encoding a `response_format`/`tools` body because
 * the request no longer goes through SillyTavern — it is a direct AI SDK call.
 *
 * Never throws: a content-filter / schema-refusal surfaces as `NoObjectGenerated-
 * Error`, which we unwrap into `{ object: null, finishReason }` so the caller can
 * classify it (a JSON-mode `content_filter` → a `failed` extraction, held, not
 * dropped). `payload` is the SAME object `buildGenerateBody` produces.
 */
export async function structuredGenerate<T>(
  connection: ConnectionSettings,
  p: GeneratePayload,
  apiKey: string | null,
  schema: z.ZodType<T>,
  opts?: {
    schemaName?: string;
    schemaDescription?: string;
    signal?: AbortSignal;
    managed?: boolean;
    /** The backend's effective routing — without it a managed structured call
     *  took the GLOBAL host pin, i.e. memory extraction ran on two hosts chosen
     *  for a different model (2026-09-06 review). */
    routing?: OpenRouterRouting;
  }
): Promise<StructuredGenerateResult<T>> {
  const source = p.chat_completion_source ?? connection.source;
  const modelId = p.model ?? connection.model;
  // Test-only seam (dev/test): when a mock model is injected, use it instead of
  // building a real provider one — so a test can drive the WHOLE
  // extractEntities → structuredGenerate → generateObject path against a
  // MockLanguageModelV3 with no live provider (scripts/memory-tests.ts, 1.2
  // gap-2). The structured-path analogue of fullStreamToParts' mock. `__set...`
  // is a no-op in production, so this is null there.
  await assertByokRouting(source, p, opts);
  const model =
    __testStructuredModel ?? buildModel(source, modelId, apiKey, p, { managed: opts?.managed, routing: opts?.routing });
  return structuredGenerateWithModel(model, {
    messages: p.messages,
    temperature: p.temperature,
    maxOutputTokens: p.max_tokens,
    schema,
    schemaName: opts?.schemaName,
    schemaDescription: opts?.schemaDescription,
    signal: opts?.signal,
  });
}

/**
 * The provider-independent half of {@link structuredGenerate}: run generateObject
 * against an already-built model and normalize the result. Exported so it can be
 * unit-tested against a mock LanguageModelV3 with no live provider (see
 * test:inference) — the same split as {@link fullStreamToParts}.
 */
export async function structuredGenerateWithModel<T>(
  model: LanguageModel,
  opts: {
    messages: ModelMessage[];
    temperature?: number;
    maxOutputTokens?: number;
    schema: z.ZodType<T>;
    schemaName?: string;
    schemaDescription?: string;
    signal?: AbortSignal;
  }
): Promise<StructuredGenerateResult<T>> {
  const startedAt = Date.now();
  try {
    const result = await generateObject({
      model,
      schema: opts.schema,
      schemaName: opts.schemaName,
      schemaDescription: opts.schemaDescription,
      // Server-assigned roles; see the streamText call in generateParts.
      allowSystemInMessages: true,
      messages: opts.messages,
      temperature: opts.temperature,
      maxOutputTokens: opts.maxOutputTokens,
      abortSignal: opts.signal,
    });
    const u = usageTokens(result.usage);
    return {
      object: result.object,
      finishReason: normalizeFinishReason(result.finishReason),
      promptTokens: u.prompt,
      completionTokens: u.completion,
      hasProviderUsage: u.ok,
      costUsd: readOpenRouterCost(result.providerMetadata),
      text: (() => {
        try {
          return JSON.stringify(result.object);
        } catch {
          return "";
        }
      })(),
      durationMs: Date.now() - startedAt,
      servedHost: parseOpenRouterUsage(result.providerMetadata).servedHost,
    };
  } catch (err) {
    // A refusal / content filter / schema rejection surfaces here. The error
    // carries the provider's finishReason (e.g. "content-filter" or "length") and
    // any partial usage — enough for the caller to classify + bill honestly.
    if (NoObjectGeneratedError.isInstance(err)) {
      const u = usageTokens(err.usage);
      return {
        object: null,
        finishReason: normalizeFinishReason(err.finishReason),
        promptTokens: u.prompt,
        completionTokens: u.completion,
        hasProviderUsage: u.ok,
        costUsd: null,
        text: err.text ?? "",
        durationMs: Date.now() - startedAt,
        servedHost: null,
      };
    }
    // Any other throw (transport, bad key, provider 5xx) is a HARD error — the
    // caller's try/catch holds the pointer and retries next turn, same as the
    // free-text path's non-ok Response. Re-throw so it isn't misread as a refusal.
    throw err;
  }
}

/**
 * {@link structuredGenerateWithModel}'s twin for a task whose model answers in
 * marker-delimited PLAIN TEXT (`TaskDef.textParse`) instead of a json_schema
 * `response_format` — same messages, same knobs, same result shape, so a call
 * site swaps one function for the other and nothing downstream changes.
 *
 * `text` stays what every consumer of the structured result expects: the JSON
 * of the validated object, or — on a miss — the JSON of the REJECTED candidate,
 * so the failure code can still name the field. Only a reply with no markers at
 * all (`parse` → null) comes back raw.
 */
export async function markedTextGenerateWithModel<T>(
  model: LanguageModel,
  opts: {
    messages: ModelMessage[];
    temperature?: number;
    maxOutputTokens?: number;
    schema: z.ZodType<T>;
    parse: (text: string) => unknown;
    signal?: AbortSignal;
  },
): Promise<StructuredGenerateResult<T>> {
  const startedAt = Date.now();
  const result = await generateText({
    model,
    allowSystemInMessages: true,
    messages: opts.messages,
    temperature: opts.temperature,
    maxOutputTokens: opts.maxOutputTokens,
    abortSignal: opts.signal,
  });
  const candidate = opts.parse(result.text);
  const parsed = opts.schema.safeParse(candidate);
  const u = usageTokens(result.usage);
  return {
    object: parsed.success ? parsed.data : null,
    finishReason: normalizeFinishReason(result.finishReason),
    promptTokens: u.prompt,
    completionTokens: u.completion,
    hasProviderUsage: u.ok,
    costUsd: readOpenRouterCost(result.providerMetadata),
    text: parsed.success ? JSON.stringify(parsed.data) : candidate == null ? result.text : JSON.stringify(candidate),
    durationMs: Date.now() - startedAt,
    servedHost: parseOpenRouterUsage(result.providerMetadata).servedHost,
  };
}

/** Base URL for a source's OpenAI-compatible `/models` listing — the SAME
 *  resolver the generate path uses, so a successful listing implies the same
 *  routing the real chat will take. (OpenRouter's listing base is its
 *  `ProviderDef.baseUrl`; azure/claude have none → "" → caller falls back.) */
function modelsBaseUrl(connection: ConnectionSettings): string {
  const base =
    resolveBaseUrl(connection.source, {
      reverseProxy: connection.reverseProxy,
      customUrl: connection.customUrl,
      workersAiAccountId: connection.workersAiAccountId,
    }) ?? "";
  return base.replace(/\/+$/, "");
}

/** Ceiling on the `/models` metadata read. A provider that can't list its models in
 *  10s is unreachable for our purposes, and the caller (connection test / model
 *  picker) has a user waiting on it. */
const MODEL_LIST_TIMEOUT_MS = 10_000;

/**
 * Native model listing — GET the provider's OpenAI-compatible `/models`. Replaces
 * the ST `/status` enumerate. Used by the model-list endpoint and the
 * connection-test route (for sources that enumerate). Returns ok=false (with a
 * status/detail) on failure so callers can fall back to suggested models / show
 * the provider message, exactly as the ST path did.
 */
export async function nativeListModels(
  connection: ConnectionSettings,
  apiKey: string | null
): Promise<{ ok: boolean; status: number; models: ModelInfo[]; detail?: string }> {
  const base = modelsBaseUrl(connection);
  if (!base) return { ok: false, status: 0, models: [] };
  // Only BYOK connections list models this way (the managed catalog is read from
  // the DB), so a user-typed base URL here is always subject to the SSRF gate.
  const override = userBaseUrlOverride(connection.source, {
    reverse_proxy: connection.reverseProxy,
    custom_url: connection.customUrl,
  });
  if (override) {
    const checked = await assertByokUrl(override);
    if ("error" in checked) return { ok: false, status: 400, models: [], detail: checked.error };
  }
  try {
    const res = await fetch(`${base}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      // A model list is a fast metadata read; anything slower is a dead provider.
      // Baked in rather than a parameter because NO caller has one to pass and a
      // hang here blocks the connection-test route the user is waiting on (#22).
      signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { ok: false, status: res.status, models: [], detail: await res.text().catch(() => "") };
    }
    return { ok: true, status: 200, models: parseModels(await res.json()) };
  } catch (err) {
    return { ok: false, status: 0, models: [], detail: errorMessage(err) };
  }
}
