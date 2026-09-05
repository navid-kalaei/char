// The chat-stream pump — the MECHANISM half of a turn's response. It owns the
// `ReadableStream`, forwards live deltas to the client, keeps draining the
// upstream after a client disconnect so the full reply is still persisted, emits
// the wire markers, and orders persist-before-close. Everything POLICY (how to
// clean the text, where to persist it, how to bill the turn, how to classify an
// error) is injected as `PumpHooks` — so the route keeps its domain knowledge in
// small closures and this file stays provider/DB-agnostic and unit-testable.
//
// Lifted verbatim (behavior-preserving) out of src/app/api/chat/route.ts's
// inline `ReadableStream.start`. The load-bearing invariants are called out
// inline — see docs/archive/code-quality/priority-3-stream-pump-extraction.md.

import { FINAL_MARKER, encodeError } from "@/lib/inference/protocol";
import { parseSseStream, type ProviderUsage } from "@/lib/inference/sse";
import { normalizeFinishReason, type FinishReason } from "@/lib/inference/finish-reason";

/** What a finished turn produced — handed to `meterTurn` for usage + settle. */
export interface PumpResult {
  /** Raw concatenated model output THIS call (pre-cleanup; what the provider
   * billed). Empty string if nothing streamed. */
  assembled: string;
  /** Cleaned reply (ST-style cleanup). Empty ⇒ no billable output. */
  cleaned: string;
  /** What was persisted + shown: `cleaned`, or the joined whole in continue mode. */
  finalText: string;
  /** Provider-reported counts if the source appended a usage chunk; null
   * otherwise → caller estimates. */
  providerUsage: ProviderUsage | null;
  /** The persisted message + swipe slot this generation filled (null if persist
   * failed or there was no output). */
  messageId: string | null;
  swipeId: number | null;
  /** Time to first content delta (ms from stream start); null if none arrived. */
  ttftMs: number | null;
  /** Total wall time reading the model's response body (ms). */
  durationMs: number;
  /** True when the CLIENT disconnected mid-stream (the reply may still have
   * persisted) — lets the route's lifecycle event tell "user left" apart from
   * "provider produced nothing". */
  clientGone: boolean;
  /** The provider's normalized stop reason for the LAST attempt, or null when it
   * reported none. On an empty stream this is the whole diagnosis:
   * `content_filter` is a refusal (retrying just refuses again), anything else
   * is a host that went quiet. */
  finishReason: FinishReason | null;
  /** How many upstream attempts this turn consumed (1 = no retry). */
  attempts: number;
}

export interface PumpHooks {
  /** Clean the raw assembled text into the canonical reply. Returns "" if the
   * reply is effectively empty (⇒ no FINAL_MARKER, no persist, release the hold). */
  cleanReply(assembled: string): string;
  /** Map a non-empty cleaned reply to what should be persisted + shown — identity
   * for ordinary turns, the glued whole for continue mode. */
  finalize(cleaned: string): string;
  /** Persist the assistant turn (append / swipe / continue). Returns the slot ids,
   * or null if persistence failed (logged by the hook). Called BEFORE the
   * controller closes — a disconnected client makes close() throw, so doing it
   * after would silently drop the reply. */
  persistReply(args: {
    cleaned: string;
    finalText: string;
  }): Promise<{ messageId: string | null; swipeId: number | null } | null>;
  /** Record usage + settle/release the wallet hold. Fire-and-forget: called AFTER
   * the controller closes and never awaited, so it can't delay the client. The
   * hook decides record+settle (cleaned) vs release-only (empty). */
  meterTurn(result: PumpResult): void;
  /** Classify + log a provider error that arrived MID-stream (raw text carries
   * key fragments / request ids — the hook redacts + logs it). The user-safe
   * {code,message} rides the error channel, never as character dialogue. */
  classifyMidStreamError(rawMessage: string): { code: string; message: string };
  /** Classify + log a transport exception while reading the stream. */
  classifyTransportError(err: unknown): { code: string; message: string };
  /** The user-safe error for a turn that ended EMPTY with a known stop reason —
   * `length` (the whole pot went to hidden thinking; the reply-length setting is
   * too small for this model) or `content_filter` (a refusal). Null ⇒ nothing
   * specific to say; the client falls back to its generic "no response". Kept a
   * hook so the copy lives with the route, not here. */
  emptyFinishError?(finishReason: FinishReason): { code: string; message: string } | null;
}

/** Optional per-turn extras appended to the stream. */
export interface PumpOptions {
  /** The truncation-notice suffix (encodeNotice, §11.19) appended AFTER
   * FINAL_MARKER + the reply, or "" for nothing to say. A FUNCTION of the
   * provider's stop reason because half of what it reports — the reply itself
   * being cut at the cap (`length`) — is only known once the stream has ended.
   * Building it (trim policy + copy) stays in the route, keeping this file
   * provider/DB-agnostic; the pump only forwards the result verbatim. */
  notice?: (finishReason: FinishReason | null) => string;
  /** Called ONCE when the model's stream is over — the release half of a
   *  resource the route held for the stream's duration (today: the chat
   *  concurrency slot, chat-concurrency.ts). Runs on every termination path,
   *  including a bodyless upstream and a client disconnect.
   *
   *  Deliberately BEFORE persist + close, not after: what the slot bounds is the
   *  streaming phase, which is over here, and releasing after close would race a
   *  client that starts its next turn the instant the stream ends. */
  onStreamEnd?: () => void;
  /**
   * Reopen the upstream for ONE more attempt after a stream that produced no
   * text at all. Returns a fresh streamable response, or null when there is
   * nothing to retry with.
   *
   * Why here and not in the failover loop: `resolveUpstream` picks a backend on
   * the RESPONSE HEADERS (`resp.ok && resp.body`) and breaks on the first
   * streamable 200, so a host that accepts the request and then sends zero
   * content looks like success at the only point failover can act — and so does
   * it to OpenRouter's own `order`/`allow_fallbacks` routing one layer below.
   * The emptiness is only knowable here, after the body is drained. Nothing was
   * emitted to the client and nothing was billed, so re-running the call is
   * transparent: the user just waits longer.
   *
   * NOT called when the provider said `content_filter` — that is a refusal, and
   * it will refuse again. See docs/architecture/... (empty-stream retry).
   */
  reopen?: () => Promise<Response | null>;
}

/**
 * Build the response stream for one turn. `upstream` is the streamable 200 from
 * the provider (real, fake-inference, or our synthesized SSE). The returned
 * stream forwards live text to the client, then emits FINAL_MARKER + the
 * canonical reply once generation finishes.
 */
export function pumpTurn(
  upstream: Response,
  hooks: PumpHooks,
  options: PumpOptions = {},
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      // A 200 with no body is a bodyless/failed upstream. Today `upstream` is the
      // in-memory stream from partsToSseResponse, so body is present — but this
      // was a `upstream.body!.getReader()` non-null assertion, a null-deref crash
      // mid-request if `upstream` is ever a raw provider/proxy Response again
      // (Item 21 / §24). Guard it: emit a classified error on the error channel,
      // release the wallet hold via meterTurn (the empty/no-output path), close.
      // Do NOT drop the `!` back in.
      if (!upstream.body) {
        options.onStreamEnd?.();
        const friendly = hooks.classifyTransportError(new Error("upstream response had no body"));
        try {
          controller.enqueue(encoder.encode(encodeError(friendly.code, friendly.message)));
          controller.close();
        } catch {
          // client already gone — nothing to flush.
        }
        hooks.meterTurn({
          assembled: "",
          cleaned: "",
          finalText: "",
          providerUsage: null,
          messageId: null,
          swipeId: null,
          ttftMs: null,
          durationMs: 0,
          clientGone: false,
          // A bodyless upstream never streamed, so there is no stop reason to
          // report and the one attempt is the one that failed.
          finishReason: null,
          attempts: 1,
        });
        return;
      }
      // Server-observed timing. streamStart = "began reading the response body"
      // (headers already received); firstTokenAt = first content delta; the end
      // is stamped in finally. All best-effort observability — never gates output.
      const streamStart = Date.now();
      let firstTokenAt: number | null = null;
      let assembled = "";
      let providerUsage: ProviderUsage | null = null;
      let finishReason: FinishReason | null = null;
      let attempts = 0;
      // Set when a mid-stream provider error was already surfaced to the client:
      // that turn is diagnosed and must NOT be silently retried underneath it.
      let sawStreamError = false;
      // True once the client disconnects. We stop forwarding bytes but keep
      // draining upstream so the FULL reply is still persisted.
      let clientGone = false;

      const emit = (text: string) => {
        if (!text || clientGone) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          // Client disconnected, controller closed. Don't abort — keep reading
          // upstream below so the assistant turn is saved whole.
          clientGone = true;
        }
      };

      // The reader of the attempt currently being drained — the `finally` below
      // cancels + releases it, so a retry must hand it the NEW reader (the first
      // attempt's is already exhausted by then).
      // A ref, not a bare `let`: assigned only inside `drain`'s closure, which
      // control-flow analysis cannot see — a plain local narrows to `never` by
      // the time the `finally` reads it.
      const readerRef: { current: ReadableStreamDefaultReader<Uint8Array> | null } = {
        current: null,
      };

      /** Drain ONE upstream body into the accumulators above. */
      const drain = async (body: ReadableStream<Uint8Array>): Promise<void> => {
        attempts += 1;
        readerRef.current = body.getReader();
        for await (const ev of parseSseStream(readerRef.current)) {
          if (ev.type === "text") {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            assembled += ev.text;
            emit(ev.text);
          } else if (ev.type === "usage") {
            // Latest usage chunk wins (arrives last, empty choices — no collision).
            // The event IS a ProviderUsage (plus its discriminant) — no re-spelling.
            providerUsage = ev;
          } else if (ev.type === "finish") {
            finishReason = normalizeFinishReason(ev.rawReason);
          } else if (ev.type === "error") {
            // Mid-stream provider error → classified message on the error channel.
            // parseSseStream returns after this, ending the loop.
            sawStreamError = true;
            const friendly = hooks.classifyMidStreamError(ev.rawMessage);
            emit(encodeError(friendly.code, friendly.message));
          }
          // "done": loop ends naturally.
        }
      };

      try {
        await drain(upstream.body);
        // An empty stream is a host that accepted the request and then sent
        // nothing. Retry ONCE — but never over a refusal (it refuses again), a
        // diagnosed mid-stream error, or a client that already left.
        // Not over `length` either: an empty stream that ran out of budget is
        // deterministic (the model's minimum think exceeds the pot) — re-running
        // it just repeats the wait. Measured 2026-09-05 at a 64-token ceiling.
        if (
          assembled === "" &&
          !sawStreamError &&
          !clientGone &&
          finishReason !== "content_filter" &&
          finishReason !== "length" &&
          options.reopen
        ) {
          const retry = await options.reopen();
          if (retry?.body) {
            // Timing/usage restart with the attempt that actually produced text;
            // the first attempt contributed no tokens and nothing billable.
            providerUsage = null;
            finishReason = null;
            await drain(retry.body);
          }
        }
        // Still empty, with a stop reason that explains it: say so on the error
        // channel instead of leaving the client to guess "no response".
        if (assembled === "" && !sawStreamError && !clientGone && finishReason) {
          const friendly = hooks.emptyFinishError?.(finishReason);
          if (friendly) emit(encodeError(friendly.code, friendly.message));
        }
      } catch (err) {
        const friendly = hooks.classifyTransportError(err);
        emit(encodeError(friendly.code, friendly.message));
      } finally {
        // The model is done streaming — hand back whatever the route held for
        // that phase before the (slower) persist + close work below.
        options.onStreamEnd?.();
        const durationMs = Date.now() - streamStart;
        // Cleanup the finished reply (cut where the model starts writing the
        // user's turn, strip leaked labels, drop a dangling half-sentence).
        const cleaned = hooks.cleanReply(assembled);
        // Continue mode glues onto the existing reply; otherwise identity.
        const finalText = cleaned ? hooks.finalize(cleaned) : "";

        // Persist FIRST, before touching the controller. A disconnected client
        // leaves the controller closed, so controller.close() throws below —
        // persisting after would skip the append and silently drop the reply.
        let messageId: string | null = null;
        let swipeId: number | null = null;
        if (cleaned) {
          const persisted = await hooks.persistReply({ cleaned, finalText });
          if (persisted) {
            messageId = persisted.messageId;
            swipeId = persisted.swipeId;
          }
          // Hand the client the canonical text so what stays on screen matches
          // what we stored — no stale raw stream lingering until reload. The
          // truncation notice (§11.19), if any, trails the reply: the client
          // strips it from the displayed text and routes it to the notice chip.
          emit(FINAL_MARKER + finalText + (options.notice?.(finishReason) ?? ""));
        }
        try {
          if (!clientGone) controller.close();
        } catch {
          // already closed by a client disconnect — nothing to do.
        }
        // Cancel the reader on every exit so the body is explicitly torn down
        // rather than abandoned mid-read (correct Web-Streams teardown; runs
        // AFTER the loop, so it can never truncate the drain-to-persist).
        // DEFENSIVE, not load-bearing in today's architecture: `upstream` here is
        // the IN-MEMORY stream synthesized by `partsToSseResponse` (provider.ts),
        // not a raw provider `fetch` Response — the real server→provider socket is
        // owned by the AI SDK inside `generateParts`, whose background loop drains
        // it to completion independent of this reader, so there is no keep-alive
        // socket for us to leak here. This cancel becomes load-bearing again the
        // moment `upstream` is ever a raw provider Response (see
        // docs/archive/code-quality/code-fragility-audit.md §24). cancel() rejects on an already-errored
        // stream (the transport path) — swallow it.
        // Null only if the first getReader() itself threw — nothing to reclaim.
        const lastReader = readerRef.current;
        try {
          await lastReader?.cancel();
        } catch {
          // stream already errored/closed — nothing left to reclaim.
        }
        try {
          lastReader?.releaseLock();
        } catch {
          // reader may already be released if upstream errored.
        }

        // Usage capture + settle — fire-and-forget, AFTER the client is released
        // (the stream is already closed, so this can't delay it). The hook
        // branches record+settle (cleaned) vs release-only (empty). Runs on every
        // termination path the finally reaches, including a client disconnect.
        hooks.meterTurn({
          assembled,
          cleaned,
          finalText,
          providerUsage,
          messageId,
          swipeId,
          ttftMs: firstTokenAt !== null ? firstTokenAt - streamStart : null,
          durationMs,
          clientGone,
          finishReason,
          attempts,
        });
      }
    },
  });
}
