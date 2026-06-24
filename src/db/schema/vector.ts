import { pgTable, index, primaryKey, text, integer, bigint, vector } from "drizzle-orm/pg-core";

// vector-store.ts — pgvector-backed per-chat memory. The `vector` extension is
// created by migration 0000 (CREATE EXTENSION, drizzle-kit can't emit it). The
// cosine `<=>` KNN query stays raw SQL in the query layer. No ANN index today
// (exact per-scope KNN is correct at current scale).

export const vectorMemory = pgTable(
  "vector_memory",
  {
    userId: text("user_id").notNull(),
    collectionId: text("collection_id").notNull(),
    idx: integer().notNull(),
    hash: bigint({ mode: "number" }).notNull(),
    content: text().notNull(),
    embedding: vector({ dimensions: 384 }).notNull(),
  },
  (table) => [
    index("vector_memory_scope_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.collectionId.asc().nullsLast(),
    ),
    primaryKey({
      columns: [table.collectionId, table.hash, table.userId],
      name: "vector_memory_pkey",
    }),
  ],
);
