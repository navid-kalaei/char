// SSE parsing for the chat stream — the consumer half of the inference seam.
// Turns the upstream OpenAI-format byte stream (a real provider response, the
// fake-inference response, or our own synthesized SSE from provider.ts) into a
// flat sequence of typed events. This is the part the chat route used to inline
// in its `ReadableStream.start`; pulled out so it can be unit-tested against a
// canned byte stream with no provider, no network, and no DB.
//
// Provider-side parts live in provider.ts as `GenPart`; this `StreamEvent` is
// distinct on purpose — the route always consumes a `Response` *body*, so the
// SSE-on-the-wire parse is the real seam regardless of who produced the bytes.

/** One SSE `data:` payload, OpenAI chat-completions shape. */
export interface SseDelta {
  choices?: Array<{
    delta?: { content?: string };
    message?: { content?: string };
    text?: string;
    // The stop reason, on the LAST choice chunk. Parsed because an empty stream
    // is otherwise indistinguishable from a safety refusal: a provider that
    // blocks the turn returns 200, streams no content, and says WHY only here
    // (finish-reason.ts). `native_*` is OpenRouter's passthrough of the
    // upstream's own spelling, kept as the fallback for hosts that leave the
    // normalized field null.
    finish_reason?: string | null;
    native_finish_reason?: string | null;
  }>;
  // Final chunk when stream_options.include_usage is honoured: empty choices
  // plus the provider's exact token accounting (includes hidden reasoning
  // tokens for o-series/thinking models, which a text estimate can't see).
  // `cost` is OpenRouter's own billed amount in USD (with usage:{include:true}).
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
    // Reasoning/thinking tokens (subset of completion_tokens) for thinking models,
    // when the provider reports them (OpenRouter usage:{include:true}).
    completion_tokens_details?: { reasoning_tokens?: number };
    // Prompt tokens served from the provider's prefix cache (subset of
    // prompt_tokens) — DeepSeek/OpenAI-style automatic caching, or Anthropic
    // cache reads normalized by the serving layer. Audit C1's success metric.
    prompt_tokens_details?: { cached_tokens?: number };
    // The OpenRouter host that actually SERVED this call (margin-integrity-plan
    // P5). Our own synthesized SSE writes it (provider.ts); a real upstream that
    // doesn't report one simply omits it.
    provider?: string;
  };
  error?: { message?: string };
}

/**
 * Provider-reported token counts (+ billed cost on OpenRouter), when the source
 * appended a usage chunk. The ONE shape for provider usage across the inference
 * seam — the SSE `usage` event, the provider-side `GenPart`, and the pump's
 * result all carry exactly this.
 */
export interface ProviderUsage {
  promptTokens: number;
  completionTokens: number;
  /** Reasoning/thinking tokens (subset of completionTokens) for thinking models;
   * 0 when the provider doesn't report them. */
  reasoningTokens: number;
  /** Prompt tokens served from the provider's prefix cache (subset of
   * promptTokens); 0 when the provider doesn't report them. The measurable half
   * of audit C1 — the stable-prefix split is only proven by this climbing. */
  cachedTokens: number;
  /** Present only when the provider reported its own billed cost (OpenRouter) —
   * the caller records that verbatim instead of estimating from the price table. */
  costUsd: number | null;
  /** Which OpenRouter host actually served the call, when it said so (P5). We pin
   * `provider.order` for managed traffic with `allow_fallbacks: true`, so the pin
   * is a preference — this is what makes a silent fallback visible instead of
   * three weeks of unattributed margin/latency. Null on every non-OpenRouter
   * source and whenever the field is absent. */
  servedHost: string | null;
}

/** Read the provider's usage chunk, or null if this payload isn't one. */
export function extractUsage(payload: SseDelta): ProviderUsage | null {
  const u = payload.usage;
  if (!u) return null;
  const p = u.prompt_tokens;
  const c = u.completion_tokens;
  if (typeof p !== "number" || typeof c !== "number") return null;
  if (!Number.isFinite(p) || !Number.isFinite(c)) return null;
  const costUsd =
    typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0 ? u.cost : null;
  const r = u.completion_tokens_details?.reasoning_tokens;
  const reasoningTokens = typeof r === "number" && Number.isFinite(r) && r >= 0 ? r : 0;
  const cached = u.prompt_tokens_details?.cached_tokens;
  const cachedTokens = typeof cached === "number" && Number.isFinite(cached) && cached >= 0 ? cached : 0;
  const host = typeof u.provider === "string" ? u.provider.trim() : "";
  return { promptTokens: p, completionTokens: c, reasoningTokens, cachedTokens, costUsd, servedHost: host || null };
}

function extractDeltaText(payload: SseDelta): string {
  const choice = payload.choices?.[0];
  if (!choice) return "";
  return choice.delta?.content ?? choice.message?.content ?? choice.text ?? "";
}

/** A normalized event off the SSE stream. The pump turns these into bytes +
 * persistence + billing; this layer carries no policy. Provider error text is
 * passed through RAW (`rawMessage`) — the caller classifies + redacts it. */
/** The raw stop reason on a choice chunk, or null. `native_finish_reason` is the
 *  fallback: some OpenRouter hosts leave the normalized field null and only
 *  report their own spelling. */
function extractFinishReason(payload: SseDelta): string | null {
  const choice = payload.choices?.[0];
  if (!choice) return null;
  return choice.finish_reason ?? choice.native_finish_reason ?? null;
}

export type StreamEvent =
  | { type: "text"; text: string }
  | ({ type: "usage" } & ProviderUsage)
  | { type: "error"; rawMessage: string }
  /** The provider's stop reason, raw. Emitted at most once, when a choice chunk
   *  carries one. The caller normalizes (finish-reason.ts) — this layer stays
   *  policy-free. */
  | { type: "finish"; rawReason: string }
  | { type: "done" };

/**
 * Parse an upstream SSE body into `StreamEvent`s. Mirrors the OpenAI wire format
 * the chat route always receives: events separated by `\n\n`, `data:` lines
 * within an event joined, `[DONE]` terminates, non-JSON heartbeats/comments
 * skipped. A `{error}` chunk yields a terminal `error` event then stops (the
 * HTTP status is already 200 by then, so the error rides the stream). The
 * generator returns when the reader is exhausted, on `[DONE]`, or after an
 * error — exactly the three ways the old inline loop left its `while`.
 */
export async function* parseSseStream(
  reader: ReadableStreamDefaultReader<Uint8Array>
): AsyncGenerator<StreamEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIdx: number;
    while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
      const rawEvent = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);

      const dataLines = rawEvent
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart());
      if (dataLines.length === 0) continue;
      const data = dataLines.join("\n");
      if (data === "[DONE]") {
        yield { type: "done" };
        return;
      }
      let json: SseDelta;
      try {
        json = JSON.parse(data) as SseDelta;
      } catch {
        // skip non-JSON heartbeats/comments
        continue;
      }
      if (json.error?.message) {
        yield { type: "error", rawMessage: json.error.message };
        return;
      }
      // The usage chunk arrives last with empty choices, so this never collides
      // with a content delta.
      const usage = extractUsage(json);
      if (usage) {
        yield { type: "usage", ...usage };
      }
      const delta = extractDeltaText(json);
      if (delta) yield { type: "text", text: delta };
      // AFTER the text: the final chunk of a normal stream carries both the last
      // delta and the stop reason, and the text must not be held up behind it.
      const rawReason = extractFinishReason(json);
      if (rawReason) yield { type: "finish", rawReason };
    }
  }
}
