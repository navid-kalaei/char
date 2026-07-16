// pgvector-backed vector store — Phase 3 of the SillyTavern decoupling
// (docs/archive/sillytavern-decoupling/st-decoupling-and-character-storage.md §5c). Replaces ST's vectra file
// store. Embeddings come from the local model (embedder.ts); storage + cosine
// search live in the existing Postgres via the `vector` extension.
//
// Recall is ALWAYS scoped to one chat (collection_id), so search is exact
// (ORDER BY embedding <=> query) over that chat's rows — small N, fast, and
// higher-recall than an approximate index. An ivfflat/hnsw index can be added
// later if cross-collection scale ever matters; see §4a.

import { and, eq, sql } from "drizzle-orm";
import { db, vectorMemory } from "@/db/index";
import { embed, embedMany } from "@/lib/memory/embedder";
import type { MemoryItem } from "@/lib/memory/vector-memory";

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
  const vectors = await embedMany(items.map((it) => it.text));
  // Drizzle's `vector` column serializes the number[] to the pgvector literal,
  // so the multi-row insert is the plain query builder. (Only the `<=>` KNN
  // query below still needs raw SQL — there's no builder operator for it.)
  await db
    .insert(vectorMemory)
    .values(
      items.map((it, i) => {
        // vectors is embedMany(items…), so it is 1:1 with items by index.
        const embedding = vectors[i];
        if (embedding === undefined) throw new Error("Missing embedding for item.");
        return {
          userId,
          collectionId,
          idx: it.index,
          hash: it.hash,
          content: it.text,
          embedding,
        };
      })
    )
    .onConflictDoNothing();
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
  const q = await embed(queryText);
  // `<=>` is cosine DISTANCE (0 = identical). similarity = 1 - distance; keep
  // rows whose similarity >= threshold, best first.
  const { rows } = await db.execute<{ idx: number; content: string; distance: number }>(
    sql`SELECT idx, content, (embedding <=> ${toVectorLiteral(q)}::vector) AS distance
          FROM vector_memory
         WHERE user_id = ${userId} AND collection_id = ${collectionId}
         ORDER BY distance ASC
         LIMIT ${topK}`
  );
  return rows
    .filter((r) => 1 - Number(r.distance) >= threshold)
    .map((r) => ({ index: r.idx, text: r.content }));
}

/** Drop a chat's whole collection (on delete / clear / truncate). */
export async function nativePurge(userId: string, collectionId: string): Promise<void> {
  await db
    .delete(vectorMemory)
    .where(and(eq(vectorMemory.userId, userId), eq(vectorMemory.collectionId, collectionId)));
}
