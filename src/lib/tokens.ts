// Lightweight token estimation for context budgeting.
//
// We deliberately avoid pulling in a real tokenizer (tiktoken/llama) — it would
// add a heavy native/wasm dependency, and the exact count doesn't matter here.
// Budgeting only needs a *conservative* estimate plus a safety margin so the
// assembled prompt reliably fits under the model's real context window and the
// provider never silently truncates our system prompt from the front.
//
// The ~4-chars-per-token heuristic is the well-worn rule of thumb for English
// + light markup (asterisks, quotes), which is exactly what roleplay text is.

import type { StMessage } from "./connection";

/** Per-message framing overhead (role tag, separators) charged by chat APIs. */
const PER_MESSAGE_OVERHEAD = 4;
/** Chars per token. Lower = more conservative (estimates more tokens). */
const CHARS_PER_TOKEN = 4;

/** Estimate the token count of a single string. Never returns < 0. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** Estimate tokens for one chat message, including framing overhead. */
export function estimateMessageTokens(message: { content: string }): number {
  return estimateTokens(message.content) + PER_MESSAGE_OVERHEAD;
}

/** Estimate tokens for a list of chat messages. */
export function estimateMessagesTokens(messages: Array<{ content: string }>): number {
  let total = 0;
  for (const m of messages) total += estimateMessageTokens(m);
  return total;
}

export type { StMessage };
