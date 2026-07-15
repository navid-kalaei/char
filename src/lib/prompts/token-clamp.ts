// Bounding text and message slices to a token budget — the ONE implementation, shared
// by every site that must hand a model an input it can actually accept.
//
// WHY THIS IS A SHARED MODULE. The same defect has now been found four times, in four
// places, each of which force-included content it had already decided was too big:
//
//   - compose()'s depth injections   (audit §11.3)  — persona/note/lorebook at depth
//   - compose()'s newest history turn (audit §11.21) — "the model must have something
//     to answer", so it went in at ANY size
//   - the memory extractor's chunk planner — "an over-budget lone message still forms
//     its own chunk" (entity-extraction/budgeting.ts)
//   - the summariser's slice — rendered whole, with no input budget at all
//
// Every one of them ends the same way: a prompt over the model's window, a provider
// 400/502, and (where money is involved) a wallet hold on a turn that could never have
// succeeded. The cure is always the same shape, so it lives in one place.
//
// THE RULE: clamp, never drop. Content the caller has decided is non-droppable is
// TRUNCATED to fit and the truncation is REPORTED — never silently discarded, and never
// allowed through at full size. A truncated author's note beats a vanished one; a
// truncated question beats a failed turn.
//
// The stored record is never modified — only the copy we send to the model.

import type { ChatMessage } from "@/lib/chat/chats";
import { estimateTokens } from "@/lib/prompts/tokens";
import type { TokenizerId } from "@/lib/prompts/tokenizer";

/** Marker appended to any text this module cuts, so a reader (human or model) can tell
 *  the text was truncated rather than authored that way. */
export const TRUNCATION_MARKER = " […]";

/**
 * Trim `text` to at most `cap` tokens under `count`, keeping the start. Binary search on
 * character length, so it works for ANY tokenizer (exact or heuristic) without assuming
 * a chars-per-token ratio. Appends TRUNCATION_MARKER when it actually cuts.
 *
 * `cap <= 0` yields "" — callers that must not emit an empty string check first.
 */
export function clampToTokens(
  text: string,
  cap: number,
  count: (t: string) => number
): string {
  if (cap <= 0) return "";
  if (count(text) <= cap) return text;

  /** Longest prefix of `text` costing at most `target` tokens. */
  const fit = (target: number): string => {
    if (target <= 0) return "";
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (count(text.slice(0, mid)) <= target) lo = mid;
      else hi = mid - 1;
    }
    return text.slice(0, lo);
  };

  // The marker costs tokens too. Budget for it, or the result overshoots `cap` by a
  // couple of tokens — which sounds trivial until you remember every caller here is
  // sizing a prompt against a hard provider limit and treats this function's output as
  // "at most cap". (It did overshoot: cap 100 came back as 101.)
  const markerCost = count(TRUNCATION_MARKER);
  const body = fit(cap - markerCost).trimEnd();
  const marked = body ? body + TRUNCATION_MARKER : "";

  // A tokenizer may merge tokens across the join, so verify rather than assume; if the
  // marker doesn't fit, keep the content and lose the marker (never exceed the cap).
  if (marked && count(marked) <= cap) return marked;
  return fit(cap).trimEnd();
}

export interface ClampedMessages {
  /** The messages to SEND — same order, same count; oversized bodies truncated. */
  messages: ChatMessage[];
  /** Tokens cut across all messages (0 = everything fitted). Report it; never swallow it. */
  trimmed: number;
}

/**
 * Bound each message in a slice to `perMessageCap` tokens.
 *
 * This is the guard for the "lone oversized message" case: a slice/chunk planner that
 * packs messages up to a budget must still emit a chunk for a message that exceeds the
 * budget all by itself (an empty chunk would stall the pointer forever). That lone
 * message is then, by construction, over the budget the planner just enforced — so it
 * has to be truncated here, or the call it feeds is over-context by definition.
 *
 * Message COUNT is preserved: dropping a message would silently lose a turn from a
 * transcript, and the caller's pointer/commit arithmetic is indexed on it.
 */
export function clampMessagesToBudget(
  messages: ChatMessage[],
  perMessageCap: number,
  model?: string,
  tokenizer?: TokenizerId
): ClampedMessages {
  if (!Number.isFinite(perMessageCap) || perMessageCap <= 0) {
    return { messages, trimmed: 0 };
  }
  const count = (t: string) => estimateTokens(t, model, tokenizer);
  let trimmed = 0;
  const out = messages.map((m) => {
    const before = count(m.content);
    if (before <= perMessageCap) return m;
    const content = clampToTokens(m.content, perMessageCap, count);
    trimmed += before - count(content);
    return { ...m, content };
  });
  return { messages: out, trimmed };
}

export interface BudgetedSlice {
  /** Index (exclusive) up to which the caller may claim it has PROCESSED the history.
   *  Always > `from` when there is anything to process, so a pointer can never stall. */
  end: number;
  /** The messages in [from, end), oversized bodies truncated. */
  messages: ChatMessage[];
  trimmed: number;
  /** True when `end` stopped short of `to` — the caller has a backlog left to drain on a
   *  later turn, and must SAY SO rather than let the skipped messages look processed. */
  partial: boolean;
}

/**
 * Take the longest prefix of `history[from, to)` that fits `sliceBudget` tokens.
 *
 * The pointer contract: `end` is always at least `from + 1` (when the range is non-empty),
 * even if that one message alone blows the budget — in which case it is CLAMPED to fit.
 * That is what makes the caller's high-water mark advance monotonically: a slice that
 * cannot fit must still make progress, or the same doomed call is retried every turn
 * forever (the exact shape of the summariser's un-chunked backlog bug).
 *
 * Hidden messages contribute no tokens but still fall inside the range, so the pointer
 * advances past them.
 */
export function takeSliceWithinBudget(
  history: ChatMessage[],
  from: number,
  to: number,
  sliceBudget: number,
  model?: string,
  tokenizer?: TokenizerId
): BudgetedSlice {
  const count = (t: string) => estimateTokens(t, model, tokenizer);
  const cap = Number.isFinite(sliceBudget) ? Math.max(0, sliceBudget) : Infinity;

  let end = from;
  let spent = 0;
  for (let i = from; i < to; i++) {
    const m = history[i];
    if (!m) break;
    const cost = m.hidden ? 0 : count(m.content) + 4;
    // Always admit the first message — clamped below if it doesn't fit — so the pointer
    // advances. After that, stop at the budget.
    if (end > from && spent + cost > cap) break;
    spent += cost;
    end = i + 1;
  }
  if (end === from) return { end: from, messages: [], trimmed: 0, partial: from < to };

  const raw = history.slice(from, end).filter((m) => !m.hidden);
  // The lone-oversized case: one message wider than the whole slice budget.
  const { messages, trimmed } = clampMessagesToBudget(raw, cap, model, tokenizer);
  return { end, messages, trimmed, partial: end < to };
}
