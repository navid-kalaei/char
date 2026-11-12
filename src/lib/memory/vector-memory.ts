// Semantic long-term memory for chats — RAG recall of earlier messages.
//
// Embeddings run in a local model (lib/embedder) and are stored in pgvector
// (lib/vector-store); the recall logic (RRF dual-query) lives here. Each chat is
// its own collection (keyed by chat id), so recall is scoped to its conversation.
//
// EVERY function here is best-effort: a memory failure must never break a chat.
// Callers get empty/no-op results on error (logged), exactly like the
// summariser — generation proceeds with whatever context we could assemble.

import { nativeInsert, nativeQuery, nativePurge } from "@/lib/memory/vector-store";
import { isChatPrivateById } from "@/lib/memory/private-guard";
import { reportError } from "@/lib/report-error";

export interface MemoryItem {
  /** Original index of the source message within chat.messages. */
  index: number;
  /** The message text that was embedded. */
  text: string;
}

/**
 * Report a best-effort failure. Empty recall looks exactly like "no memories", so
 * without this a dead embedder is invisible (it was, for months). Drizzle's wrapper
 * message carries the query params — here, chat text — so report its `cause`, the
 * plain driver error, instead.
 */
function reportFailure(op: "insert" | "query" | "purge", err: unknown): void {
  console.warn(`[vector-memory] ${op} error`, err);
  reportError(`vector-memory.${op}`, err instanceof Error && err.cause instanceof Error ? err.cause : err);
}

/**
 * Stable 32-bit hash of a string — deterministic dedup key for stored messages.
 * FNV-1a, kept positive.
 */
export function stableHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Embed and store messages in the chat's collection. `items` should already be
 * filtered to what isn't indexed yet (see vectorIndexedThrough on the chat).
 * Returns true on success.
 */
export async function insertMessages(
  userId: string,
  collectionId: string,
  items: MemoryItem[]
): Promise<boolean> {
  const payloadItems = items
    .map((it) => ({ hash: stableHash(it.text), text: it.text, index: it.index }))
    .filter((it) => it.text.trim().length > 0);
  if (payloadItems.length === 0) return true;
  try {
    // Belt and braces: a private chat's text is never embedded (callers check
    // first). Inside the try so a failed lookup fails CLOSED, best-effort.
    if (await isChatPrivateById(userId, collectionId)) return false;
    return await nativeInsert(userId, collectionId, payloadItems);
  } catch (err) {
    reportFailure("insert", err);
    return false;
  }
}

/**
 * Retrieve the most semantically relevant stored messages for `queryText`.
 * Returns chronologically-sortable MemoryItems (with their original indices),
 * or [] on any failure. `topK` results, filtered by `threshold` score.
 */
export async function queryMemory(
  userId: string,
  collectionId: string,
  queryText: string,
  topK: number,
  threshold: number
): Promise<MemoryItem[]> {
  if (!queryText.trim() || topK <= 0) return [];
  try {
    // The query text is embedded too; a private chat's is never sent to the embedder.
    if (await isChatPrivateById(userId, collectionId)) return [];
    return await nativeQuery(userId, collectionId, queryText, topK, threshold);
  } catch (err) {
    reportFailure("query", err);
    return [];
  }
}

/**
 * Reciprocal-rank fusion of several ranked memory lists into one, deduped by
 * message index. RRF is the standard way to merge result sets from different
 * queries without needing comparable raw scores: an item's fused weight is the
 * sum of 1/(k + rank) across the lists it appears in, so something ranked high
 * by ANY query rises, and something ranked decently by BOTH rises further.
 *
 * We use it to blend a "recent context" query with a "latest user message"
 * query: the first keeps recall anchored to what's happening now, the second
 * guarantees a topic pivot (e.g. "what was the codeword from lesson one?") isn't
 * drowned out by surrounding off-topic chatter. k=60 is the conventional value.
 */
export function fuseByRRF(lists: MemoryItem[][], k = 60): MemoryItem[] {
  const weight = new Map<number, number>();
  const text = new Map<number, string>();
  for (const list of lists) {
    list.forEach((item, rank) => {
      weight.set(item.index, (weight.get(item.index) ?? 0) + 1 / (k + rank));
      if (!text.has(item.index)) text.set(item.index, item.text);
    });
  }
  return [...weight.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([index]) => ({ index, text: text.get(index) as string }));
}

/** Drop the entire collection for a chat (on delete / clear). Best-effort. */
export async function purgeChat(userId: string, collectionId: string): Promise<void> {
  try {
    await nativePurge(userId, collectionId);
  } catch (err) {
    reportFailure("purge", err);
  }
}
