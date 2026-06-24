// pgvector-backed vector store — Phase 3 of the SillyTavern decoupling
// (docs/sillytavern-decoupling/ST-DECOUPLING-AND-CHARACTER-STORAGE.md §5c). Replaces ST's vectra file
// store. Embeddings come from the local model (embedder.ts); storage + cosine
// search live in the existing Postgres via the `vector` extension.
//
// Recall is ALWAYS scoped to one chat (collection_id), so search is exact
// (ORDER BY embedding <=> query) over that chat's rows — small N, fast, and
// higher-recall than an approximate index. An ivfflat/hnsw index can be added
// later if cross-collection scale ever matters; see §4a.

import { pgPool } from "./auth/db";
import { embed, embedMany } from "./embedder";
import type { MemoryItem } from "./vector-memory";

// Schema (the `vector` extension + vector_memory + its index) is now owned by
// drizzle migrations (migrations/0000_baseline.sql creates the extension first).
// No-op kept so call sites are unchanged; the table is guaranteed to exist by
// the boot-time migrator.
function ensureSchema(): Promise<void> {
  return Promise.resolve();
}

/** Format a JS number[] as a pgvector literal, e.g. "[0.1,0.2]". */
function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}

/** Embed + store items in a chat's collection. Idempotent per (collection, hash). */
export async function nativeInsert(
  userId: string,
  collectionId: string,
  items: { hash: number; text: string; index: number }[]
): Promise<boolean> {
  if (items.length === 0) return true;
  await ensureSchema();
  const vectors = await embedMany(items.map((it) => it.text));
  // One multi-row INSERT … ON CONFLICT DO NOTHING (6 columns per row).
  const placeholders = items
    .map((_, i) => {
      const b = i * 6;
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}::vector)`;
    })
    .join(", ");
  const params = items.flatMap((it, i) => [
    userId,
    collectionId,
    it.index,
    it.hash,
    it.text,
    toVectorLiteral(vectors[i]),
  ]);
  await pgPool.query(
    `INSERT INTO vector_memory (user_id, collection_id, idx, hash, content, embedding)
     VALUES ${placeholders}
     ON CONFLICT (user_id, collection_id, hash) DO NOTHING`,
    params
  );
  return true;
}

/** Cosine search within a chat's collection. Returns topK items over `threshold`. */
export async function nativeQuery(
  userId: string,
  collectionId: string,
  queryText: string,
  topK: number,
  threshold: number
): Promise<MemoryItem[]> {
  if (!queryText.trim() || topK <= 0) return [];
  await ensureSchema();
  const q = await embed(queryText);
  // `<=>` is cosine DISTANCE (0 = identical). similarity = 1 - distance; keep
  // rows whose similarity >= threshold, best first.
  const { rows } = await pgPool.query<{ idx: number; content: string; distance: number }>(
    `SELECT idx, content, (embedding <=> $1::vector) AS distance
       FROM vector_memory
      WHERE user_id = $2 AND collection_id = $3
      ORDER BY distance ASC
      LIMIT $4`,
    [toVectorLiteral(q), userId, collectionId, topK]
  );
  return rows
    .filter((r) => 1 - Number(r.distance) >= threshold)
    .map((r) => ({ index: r.idx, text: r.content }));
}

/** Drop a chat's whole collection (on delete / clear / truncate). */
export async function nativePurge(userId: string, collectionId: string): Promise<void> {
  await ensureSchema();
  await pgPool.query(`DELETE FROM vector_memory WHERE user_id = $1 AND collection_id = $2`, [
    userId,
    collectionId,
  ]);
}
