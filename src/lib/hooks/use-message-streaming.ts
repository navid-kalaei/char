"use client";

import { useState } from "react";
import type { useRouter } from "next/navigation";
import { setActivity, track } from "@/lib/analytics/analytics-client";
import { parseApiErrorBody } from "@/lib/api-client";
import { recordEvent } from "@/lib/analytics/analytics-events-client";
import {
  decodeLiveText,
  decodeError,
  decodeNotice,
  joinContinuation,
  type TruncationNotice,
} from "@/lib/inference/protocol";
import type { PrivateTurnRequest } from "@/lib/private-chat/private-turn";
import { chatMessagesApi } from "@/lib/api-urls";
import { refetchMoments } from "@/lib/moments/refetch";
import {
  type ChatError,
  type Message,
  friendlyHttpError,
  sendFailureReason,
  settleSwipe,
  withLastContent,
} from "@/lib/chat/chat-message";

/**
 * The reply pump's call signature. One declaration for the three sites that must
 * agree: the impl, the hook's return type, and the prop use-chat-messages takes.
 *
 * `message` is a new user turn, or omitted to regenerate from history.
 * `opts.swipe` regenerates the last reply as a new alternative (ST swipe).
 * `opts.continueBase` extends the existing last reply in place (ST continue).
 * Resolves false when the optimistic placeholder was fully rolled back.
 *
 * A PRIVATE chat routes every mode through the private turn instead
 * (`use-private-chat.ts`), which passes `privateBody` — the plaintext
 * transcript the server composes from and stores none of — and `onFinalText`,
 * which receives the reply as it stands when the stream ends (the browser
 * seals and stores it; the server persisted nothing).
 */
export type StreamReply = (
  message?: string,
  opts?: {
    swipe?: boolean;
    continueBase?: string;
    privateBody?: PrivateTurnRequest;
    onFinalText?: (text: string) => void;
  },
) => Promise<boolean>;

/**
 * The streaming reply pump. Owns `pending`/`error`; streams a reply into the
 * trailing placeholder the caller pushed. Kept on a raw `fetch` (not api-client)
 * because it reads `res.body` as a stream — the FINAL_MARKER/ERROR_MARKER decode
 * path (decodeLiveText/decodeError) is a wire contract and is left untouched.
 *
 * `message` is a new user turn, or omitted to regenerate from history.
 * `opts.swipe` regenerates the last reply as a new alternative (ST swipe).
 * `opts.continueBase` extends the existing last reply in place (ST continue):
 * streamed text is glued onto the given base until FINAL_MARKER delivers the
 * canonical joined whole.
 */
export function useMessageStreaming({
  characterId,
  chatId,
  chatRef,
  setMessages,
  router,
}: {
  characterId: string;
  /** Internal uuid — analytics only (`chat_id` joins server-emitted events). */
  chatId: string;
  /** Humane short ref — what the completion endpoint addresses (§10 A2). */
  chatRef: string;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  router: ReturnType<typeof useRouter>;
}): {
  pending: boolean;
  error: ChatError | null;
  setError: React.Dispatch<React.SetStateAction<ChatError | null>>;
  /** The last turn's truncation notice (§11.19), or null when nothing was
   * shortened. PER-TURN: re-derived on every `streamReply` (cleared when the turn
   * trims nothing), so switching to a larger-window model makes it vanish. */
  notice: TruncationNotice | null;
  /** Clear pending+error+notice, e.g. when the parent switches to a different chat. */
  reset: () => void;
  /** Resolves false when the optimistic placeholder was fully rolled back
   *  (nothing persisted) — the caller should restore the draft it sent. */
  streamReply: StreamReply;
} {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ChatError | null>(null);
  const [notice, setNotice] = useState<TruncationNotice | null>(null);

  function reset() {
    setPending(false);
    setError(null);
    setNotice(null);
  }

  const streamReply: StreamReply = async function streamReply(message, opts = {}) {
    const isSwipe = opts.swipe === true;
    const isContinue = opts.continueBase !== undefined;
    const base = opts.continueBase ?? "";
    // Only a brand-new user turn is a "send" for the activation funnel. Swipes,
    // continues, and regenerate/retry (all called with no `message`) reuse this
    // pump but must NOT emit message_send_failed — else success rate
    // (message_sent − message_send_failed per chat) would count re-rolls.
    const isFreshSend = message !== undefined && !isSwipe && !isContinue;
    // Dual-sink (PostHog + Postgres) the failure, deriving `reason` from the
    // server code (passed through) or the network fallback. No-op unless this
    // is a fresh send. Never carries message text — metadata only.
    const reportSendFailed = (code: string | null | undefined, httpStatus: number | null) => {
      if (!isFreshSend) return;
      const props = {
        character_id: characterId,
        chat_id: chatId,
        reason: sendFailureReason(code, httpStatus),
        http_status: httpStatus,
      };
      track("message_send_failed", props);
      recordEvent("message_send_failed", props);
    };
    // On failure: drop a brand-new placeholder turn, roll a swipe back to its
    // previous alternative, or restore a continued reply to its base text —
    // never destroy the existing reply.
    //
    // The user's own message DELIBERATELY survives a failed send: it is what
    // leaves the thread ending on a user turn, which is the condition
    // `retryReply` needs ("the only way back without typing a new message" —
    // use-chat-messages.ts) and what `canRetry` tests. Do not "fix" this into a
    // two-turn rollback; the tests below pin it, and the composer separately
    // restores the draft so nothing is lost either way.
    const rollback = () =>
      setMessages((m) =>
        isContinue ? withLastContent(m, base) : isSwipe ? settleSwipe(m) : m.slice(0, -1),
      );
    setPending(true);
    // Layer-4 exit state: while this rides every event, a $pageleave mid-turn
    // IS the "left during a streaming reply" fact. Cleared in the finally —
    // the fetch (deliberately un-aborted) outlives navigation, so the flag
    // clears even when the user has already left the room.
    setActivity({ name: "chat_reply", status: "streaming", job_id: chatId });
    // Per-turn: clear last turn's notice up front so a turn that trims nothing
    // (e.g. after switching to a larger-window model) leaves no stale chip.
    setNotice(null);
    // What the bubble shows right now — handed to `onFinalText` (private chats)
    // when the stream ends, whichever way it ends with text in it.
    let shown = "";
    try {
      const res = await fetch(chatMessagesApi(chatRef), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          opts.privateBody ?? {
            // No ids in the body: the chat rides the path and the character is
            // derived from it (§10 A3). `characterId`/`chatId` here are analytics
            // keys only — the schema stripped them, so sending them was a lie.
            message,
            swipe: isSwipe || undefined,
            continue: isContinue || undefined,
          },
        ),
      });
      if (!res.ok) {
        const errBody = parseApiErrorBody(await res.json().catch(() => ({})));
        if (errBody.code === "insufficient_credit") {
          track("balance_exhausted");
        }
        reportSendFailed(errBody.code, res.status);
        setError({
          message: errBody.error ?? friendlyHttpError(res.status),
          code: errBody.code,
        });
        rollback();
        return false;
      }
      if (!res.body) {
        reportSendFailed(undefined, res.status);
        setError({ message: "The server sent an empty reply. Try again." });
        rollback();
        return false;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      let gotChunk = false;
      let lastShown = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (!chunk) continue;
        gotChunk = true;
        acc += chunk;
        const { text: next, finalReceived } = decodeLiveText(acc);
        lastShown = next;
        // Continue mode grows the existing reply: glue streamed text onto the
        // base until FINAL_MARKER carries the canonical joined whole.
        const display = isContinue && !finalReceived ? (next ? joinContinuation(base, next) : base) : next;
        shown = display;
        setMessages((m) => withLastContent(m, display));
      }
      // A mid-stream failure rides the error channel (decodeError). A
      // FINAL_MARKER may still follow when part of the reply arrived and was
      // persisted, so the canonical text already replaced the bubble above.
      const streamErr = decodeError(acc);
      if (streamErr) {
        setError({
          message: streamErr.message || "The model returned an error. Try again.",
          code: streamErr.code,
        });
        // Nothing usable made it into the bubble — drop the placeholder.
        if (!lastShown) {
          reportSendFailed(streamErr.code, null);
          rollback();
          return false;
        }
      }
      if (!gotChunk) {
        reportSendFailed(undefined, res.status);
        setError({ message: "No response from the model. Try again." });
        rollback();
        return false;
      }
      // Surface any per-turn truncation notice (§11.19) the server appended after
      // the reply. Null unless a non-droppable source was shortened this turn.
      setNotice(decodeNotice(acc));
      if (shown) opts.onFinalText?.(shown);
      // Fold a freshly generated swipe into its message's alternatives.
      setMessages(settleSwipe);
      // The first message's achievement (decision 5): ask the moments mount to
      // re-read NOW — after the stream closed, never on send (the server's
      // unlock is fire-and-forget beside the turn; it has had the whole
      // generation to land). Not in the `finally`: a rolled-back send earned
      // nothing. Only a fresh send can unlock anything — a swipe or continue
      // would only spend a GET. The room is a focused route, so the toast is
      // READY for the first calm page rather than shown here.
      if (isFreshSend) refetchMoments();
      return true;
    } catch {
      // The raw error here is browser plumbing ("Failed to fetch") — say
      // something the user can act on instead. No HTTP response, so the funnel
      // reason resolves to "network".
      reportSendFailed(undefined, null);
      setError({
        message: "The connection was interrupted — check your internet connection and try again.",
      });
      let plainSendRolledBack = false;
      setMessages((m) => {
        if (isContinue) return m; // partial text stays; the server persists the whole reply
        if (isSwipe) return settleSwipe(m);
        const lastMsg = m[m.length - 1];
        if (lastMsg && lastMsg.content === "") {
          plainSendRolledBack = true;
          return m.slice(0, -1);
        }
        return m;
      });
      // The partial reply stays on screen; a private chat stores it (nothing
      // else will — the server persisted none of it).
      if (shown) opts.onFinalText?.(shown);
      return !plainSendRolledBack;
    } finally {
      setActivity(null);
      setPending(false);
      // Re-fetch the server components (history rail, sibling list) so the
      // chat's new activity bumps it to the top in the correct order. The
      // message view keeps its optimistic state (the effect is keyed on
      // chatId, which hasn't changed), so this doesn't disturb the thread.
      router.refresh();
    }
  };

  return { pending, error, setError, notice, reset, streamReply };
}
