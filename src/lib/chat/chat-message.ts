// Shared chat-message shape + pure helpers used by the chat panel, its hooks
// (streaming + CRUD), and the message row. Kept framework-free so the swipe
// invariants live in one place (and could be node-tested).

import type { StoredRole } from "@/lib/inference/message-roles";

export interface Message {
  /** A PRIVATE chat's message id (a browser-minted uuid): every envelope of the
   *  message is sealed to it, and index-addressed writes name it so the server
   *  can refuse one that no longer points at this message. Absent on a normal
   *  chat's messages (nothing client-side needs it there). */
  id?: string;
  role: StoredRole;
  content: string;
  /** ST-style swipes: every alternative version of a character reply,
   * including the active one (content === swipes[swipeId]). A swipeId equal to
   * swipes.length marks a NEW alternative currently being generated. */
  swipes?: string[];
  swipeId?: number;
  /** Hidden from the prompt (ST's "exclude message from prompt"): still shown
   * in the chat, greyed out, but invisible to the model. */
  hidden?: boolean;
  /** Stored send time (ms). Absent on messages created client-side this
   * session — the row simply shows no timestamp until reload. */
  at?: number;
}

export interface ChatError {
  message: string;
  /** Classified upstream error code (e.g. "auth") — drives the settings link. */
  code?: string;
}

/** Replace the last message's content, keeping its active swipe in sync
 * (content === swipes[swipeId] invariant). A swipe-in-progress (swipeId ===
 * swipes.length) is left alone — its text isn't in the array yet. */
export function withLastContent(m: Message[], content: string): Message[] {
  if (m.length === 0) return m;
  const copy = [...m];
  const last = copy[copy.length - 1];
  if (!last) return m; // length checked above; guards the index access
  const swipes =
    last.swipes && (last.swipeId ?? 0) < last.swipes.length
      ? last.swipes.map((s, si) => (si === last.swipeId ? content : s))
      : last.swipes;
  copy[copy.length - 1] = { ...last, content, ...(swipes ? { swipes } : {}) };
  return copy;
}

/** Resolve a swipe-in-progress on the last message (swipeId === swipes.length):
 * fold the streamed text in as the newest alternative, or roll back to the
 * previous one if nothing arrived. No-op for ordinary turns. */
export function settleSwipe(m: Message[]): Message[] {
  const last = m[m.length - 1];
  if (!last?.swipes || last.swipeId !== last.swipes.length) return m;
  const settled: Message = last.content
    ? { ...last, swipes: [...last.swipes, last.content], swipeId: last.swipes.length }
    : {
        ...last,
        // Roll back to the previous alternative. A swipe-in-progress always has
        // ≥1 real swipe, so this element exists; `?? last.content` only guards
        // the degenerate empty-array case (keeps content a string, not undefined).
        content: last.swipes[last.swipes.length - 1] ?? last.content,
        swipeId: last.swipes.length - 1,
      };
  return [...m.slice(0, -1), settled];
}

/** A chat still on its opener whose stored message predates seeded greeting
 * swipes: synthesize the greeting set as swipes, so the opener cycles through
 * the exact same swipe mechanism as regenerated replies (no parallel path). */
export function greetingFallback(
  m: Message,
  i: number,
  messageCount: number,
  allGreetings: string[],
): Message {
  if (m.swipes?.length || i !== 0 || m.role !== "character") return m;
  if (messageCount !== 1 || allGreetings.length < 2) return m;
  const idx = allGreetings.indexOf(m.content);
  return { ...m, swipes: allGreetings, swipeId: idx === -1 ? 0 : idx };
}

/**
 * Derive the `reason` for a `message_send_failed` analytics event from what the
 * failed send actually saw. The server-classified error code (from
 * classifyUpstreamError — e.g. "no_key", "insufficient_credit", "auth") is the
 * source of truth and passes straight through, so the failure funnel groups by
 * a code we already own. With no code:
 *   - no response at all (transport/network drop, httpStatus === null) → "network"
 *   - a response arrived but carried no code (empty body / empty stream) → "unknown"
 * Pure + framework-free so it's unit-testable and shared by the streaming hook.
 */
export function sendFailureReason(code: string | null | undefined, httpStatus: number | null): string {
  if (code) return code;
  if (httpStatus === null) return "network";
  return "unknown";
}

// Fallback when an error response carries no JSON body (proxy HTML pages,
// dropped connections). Status-class buckets only — nothing upstream-specific.
export function friendlyHttpError(status: number): string {
  if (status === 401) return "Your session has expired — refresh the page and sign in again.";
  if (status === 429) return "Too many requests right now — wait a moment and try again.";
  if (status >= 500) return "The server hit a problem generating a reply. Try again in a moment.";
  return "The request couldn't be completed. Try again — if it keeps happening, check Connection settings.";
}
