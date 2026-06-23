// Semantic long-term memory for chats — RAG recall of earlier messages.
//
// char already proxies a SillyTavern server for text generation; we reuse that
// same server's vector endpoints (st/src/endpoints/vectors.js) for embeddings
// and storage. The default "transformers" source runs a local embedding model
// (Xenova/all-mpnet-base-v2) inside the ST process — no API key, no extra
// service. Each chat is its own collection (keyed by chat id), so recall is
// scoped to the conversation it belongs to.
//
// EVERY function here is best-effort: a memory failure must never break a chat.
// Callers get empty/no-op results on error (logged), exactly like the
// summariser — generation proceeds with whatever context we could assemble.

import { stForCurrentUser } from "./auth/st-provision";
import { nativeVectors } from "./decouple-flags";
import { nativeInsert, nativeQuery, nativePurge } from "./vector-store";
import type { ConnectionSettings } from "./settings";

export interface MemoryItem {
  /** Original index of the source message within chat.messages. */
  index: number;
  /** The message text that was embedded. */
  text: string;
}

export interface VectorMemoryConfig {
  source: string;
  /** Optional model override (source-specific; blank = ST's default). */
  model?: string;
}

/**
 * Stable 32-bit hash of a string. We own the collection end-to-end (insert +
 * query + dedup all go through here), so it only needs to be deterministic —
 * it does NOT need to match ST's internal getStringHash. FNV-1a, kept positive.
 */
export function stableHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // >>> 0 → unsigned; vectra/ST store it as a plain number key.
  return h >>> 0;
}

/**
 * Default embedding model per API source. ST's vector endpoint does
 * `String(request.body.model) || 'default'`, which yields the literal
 * "undefined" (truthy) when no model is sent — so the default never fires and
 * the upstream rejects model="undefined" (a 500). We therefore ALWAYS send a
 * concrete model for API sources. Local "transformers" ignores this.
 */
const DEFAULT_EMBED_MODEL: Record<string, string> = {
  openrouter: "openai/text-embedding-3-large",
  openai: "text-embedding-3-small",
  mistral: "mistral-embed",
  cohere: "embed-english-v3.0",
  togetherai: "togethercomputer/m2-bert-80M-32k-retrieval",
  nomicai: "nomic-embed-text-v1.5",
};

/** Source-selection fields ST keys off for the embedding backend. */
function sourceFields(cfg: VectorMemoryConfig, c: ConnectionSettings): Record<string, unknown> {
  const out: Record<string, unknown> = { source: cfg.source };
  const model = cfg.model || DEFAULT_EMBED_MODEL[cfg.source];
  if (model) out.model = model;
  // For API-based embedding sources ST reuses the same secrets/proxy plumbing
  // as chat completions; pass the proxy through so e.g. an OpenAI-compatible
  // reverse proxy also serves embeddings. Local "transformers" ignores these.
  if (cfg.source !== "transformers" && c.reverseProxy.trim()) {
    out.reverse_proxy = c.reverseProxy.trim();
    if (c.proxyPassword) out.proxy_password = c.proxyPassword;
  }
  return out;
}

interface QueryResponse {
  hashes?: number[];
  metadata?: Array<{ hash: number; text: string; index: number }>;
}

/**
 * Embed and store messages in the chat's collection. `items` should already be
 * filtered to what isn't indexed yet (see vectorIndexedThrough on the chat).
 * Returns true on success.
 */
export async function insertMessages(
  userId: string,
  collectionId: string,
  items: MemoryItem[],
  cfg: VectorMemoryConfig,
  connection: ConnectionSettings
): Promise<boolean> {
  const payloadItems = items
    .map((it) => ({ hash: stableHash(it.text), text: it.text, index: it.index }))
    .filter((it) => it.text.trim().length > 0);
  if (payloadItems.length === 0) return true;
  // Phase 3: embed locally + store in pgvector. Recall logic (RRF/dual-query) is
  // unchanged; only the embed+store backend moves off ST.
  if (nativeVectors()) {
    try {
      return await nativeInsert(userId, collectionId, payloadItems);
    } catch (err) {
      console.warn("[vector-memory] native insert error", err);
      return false;
    }
  }
  try {
    const st = await stForCurrentUser(userId);
    const res = await st.fetch("/api/vector/insert", {
      method: "POST",
      body: { collectionId, items: payloadItems, ...sourceFields(cfg, connection) },
    });
    if (!res.ok) {
      console.warn(`[vector-memory] insert failed ${res.status}:`, (await res.text().catch(() => "")).slice(0, 200));
      return false;
    }
    return true;
  } catch (err) {
    console.warn("[vector-memory] insert error", err);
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
  threshold: number,
  cfg: VectorMemoryConfig,
  connection: ConnectionSettings
): Promise<MemoryItem[]> {
  if (!queryText.trim() || topK <= 0) return [];
  if (nativeVectors()) {
    try {
      return await nativeQuery(userId, collectionId, queryText, topK, threshold);
    } catch (err) {
      console.warn("[vector-memory] native query error", err);
      return [];
    }
  }
  try {
    const st = await stForCurrentUser(userId);
    const res = await st.fetch("/api/vector/query", {
      method: "POST",
      body: {
        collectionId,
        searchText: queryText,
        topK,
        threshold,
        ...sourceFields(cfg, connection),
      },
    });
    if (!res.ok) {
      console.warn(`[vector-memory] query failed ${res.status}:`, (await res.text().catch(() => "")).slice(0, 200));
      return [];
    }
    const json = (await res.json()) as QueryResponse;
    const meta = json.metadata ?? [];
    return meta
      .filter((m) => typeof m.index === "number" && typeof m.text === "string")
      .map((m) => ({ index: m.index, text: m.text }));
  } catch (err) {
    console.warn("[vector-memory] query error", err);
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
  if (nativeVectors()) {
    try {
      await nativePurge(userId, collectionId);
    } catch (err) {
      console.warn("[vector-memory] native purge error", err);
    }
    return;
  }
  try {
    const st = await stForCurrentUser(userId);
    await st.fetch("/api/vector/purge", {
      method: "POST",
      body: { collectionId },
    });
  } catch (err) {
    console.warn("[vector-memory] purge error", err);
  }
}
