// Token counting for context budgeting and UI counters.
//
// Counts route through the real per-model tokenizer (see ./tokenizer):
// tiktoken o200k/cl100k for OpenAI models, BPE/SentencePiece for the
// Llama/Mistral families — all pure JS, lazily loaded. Models we don't have a
// tokenizer for fall back to the ~4-chars-per-token heuristic, which is the
// well-worn conservative estimate for English + light markup.
//
// The `model` parameter is the active connection's model id. Callers on a hot
// path should `await preloadTokenizer(model)` once at request entry so these
// sync counts are exact rather than heuristic.
import { countTokens, type TokenizerId } from "@/lib/prompts/tokenizer";

/** Per-message framing overhead (role tag, separators) charged by chat APIs.
 *  NOTE: unrelated to `CHARS_PER_TOKEN` in tokenizer.ts, which also happens to be
 *  4 — a message-count overhead vs a chars-per-token ratio (audit #10). */
const PER_MESSAGE_OVERHEAD = 4;

/** Token count of a single string under `model`'s tokenizer. Never < 0.
 * `explicit` (Item 13) forces a managed turn's catalog tokenizer over name-sniff. */
export function estimateTokens(
  text: string,
  model?: string | null,
  explicit?: TokenizerId | null
): number {
  return countTokens(text, model, explicit);
}

/** Tokens for one chat message, including framing overhead. */
function estimateMessageTokens(
  message: { content: string },
  model?: string | null,
  explicit?: TokenizerId | null
): number {
  return estimateTokens(message.content, model, explicit) + PER_MESSAGE_OVERHEAD;
}

/** Tokens for a list of chat messages. */
export function estimateMessagesTokens(
  messages: Array<{ content: string }>,
  model?: string | null,
  explicit?: TokenizerId | null
): number {
  let total = 0;
  for (const m of messages) total += estimateMessageTokens(m, model, explicit);
  return total;
}
