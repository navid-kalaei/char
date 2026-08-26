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
}

/** Optional per-turn extras appended to the stream. */
export interface PumpOptions {
  /** A pre-built truncation-notice suffix (encodeNotice, §11.19) appended AFTER
   * FINAL_MARKER + the reply, or "" / omitted when nothing was shortened. The
   * pump forwards it verbatim — building it (and the trim policy) stays in the
   * route, keeping this file provider/DB-agnostic. */
  notice?: string;
  /** Called ONCE when the model's stream is over — the release half of a
   *  resource the route held for the stream's duration (today: the chat
   *  concurrency slot, chat-concurrency.ts). Runs on every termination path,
   *  including a bodyless upstream and a client disconnect.
   *
   *  Deliberately BEFORE persist + close, not after: what the slot bounds is the
   *  streaming phase, which is over here, and releasing after close would race a
   *  client that starts its next turn the instant the stream ends. */
  onStreamEnd?: () => void;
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
        });
        return;
      }
      const reader = upstream.body.getReader();
      // Server-observed timing. streamStart = "began reading the response body"
      // (headers already received); firstTokenAt = first content delta; the end
      // is stamped in finally. All best-effort observability — never gates output.
      const streamStart = Date.now();
      let firstTokenAt: number | null = null;
      let assembled = "";
      let providerUsage: ProviderUsage | null = null;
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

      try {
        for await (const ev of parseSseStream(reader)) {
          if (ev.type === "text") {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            assembled += ev.text;
            emit(ev.text);
          } else if (ev.type === "usage") {
            // Latest usage chunk wins (arrives last, empty choices — no collision).
            // The event IS a ProviderUsage (plus its discriminant) — no re-spelling.
            providerUsage = ev;
          } else if (ev.type === "error") {
            // Mid-stream provider error → classified message on the error channel.
            // parseSseStream returns after this, ending the loop.
            const friendly = hooks.classifyMidStreamError(ev.rawMessage);
            emit(encodeError(friendly.code, friendly.message));
          }
          // "done": loop ends naturally.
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
          emit(FINAL_MARKER + finalText + (options.notice ?? ""));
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
        try {
          await reader.cancel();
        } catch {
          // stream already errored/closed — nothing left to reclaim.
        }
        try {
          reader.releaseLock();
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
        });
      }
    },
  });
}
