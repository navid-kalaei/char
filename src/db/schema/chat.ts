import {
  pgTable,
  index,
  foreignKey,
  unique,
  primaryKey,
  text,
  integer,
  bigint,
  boolean,
} from "drizzle-orm/pg-core";

// chats.ts — chat tree. FK CASCADE down chat → chat_message → message_swipe.

export const chat = pgTable(
  "chat",
  {
    id: text().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    // The PINNED snapshot this chat composes against (immutable cardId). Editing
    // the character never disturbs a running chat — it stays on this snapshot.
    characterId: text("character_id").notNull(),
    // Which character (identity), stable across edits. Groups a character's chats
    // and drives "use latest" (shown when characterId !== lineage.currentCardId).
    // Nullable: backfilled best-effort; null when the owner no longer has the
    // character.
    lineageId: text("lineage_id"),
    title: text().default("").notNull(),
    summary: text().default("").notNull(),
    summarisedThrough: integer("summarised_through").default(0).notNull(),
    vectorIndexedThrough: integer("vector_indexed_through").default(0).notNull(),
    // High-water mark for the dynamic entity store (chat_memory_entity): messages
    // with seq < extractedThrough have been through the extraction pass. Mirrors
    // summarisedThrough; rewound on edit/swipe/truncate to roll memory back.
    extractedThrough: integer("extracted_through").default(0).notNull(),
    // Circuit-breaker (memory-extraction Concern 7): consecutive extractor
    // FAILURES on this chat (refusal / truncation / drift / hard error). At the
    // breaker threshold auto-extraction is paused so a persistently-failing chat
    // stops burning tokens (and hammering a BYOK key). Reset to 0 on any
    // committed success/empty turn and on any pointer rewind (edit/truncate).
    extractionFailures: integer("extraction_failures").default(0).notNull(),
    authorsNote: text("authors_note").default("").notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
    // Optimistic-concurrency guard for the metadata row (item #15). Every
    // writeChatMeta bumps it and CAS-checks the prior value, so a metadata write
    // can't blind-clobber a concurrent one. Under the per-chat advisory lock this
    // never fires; it's the durable backstop that makes "no blind clobber" hold
    // structurally, not just by lock convention.
    version: integer().default(0).notNull(),
  },
  (table) => [
    index("chat_user_char_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.characterId.asc().nullsLast(),
    ),
    index("chat_user_idx").using("btree", table.userId.asc().nullsLast()),
  ],
);

export const chatMessage = pgTable(
  "chat_message",
  {
    id: text().primaryKey().notNull(),
    chatId: text("chat_id").notNull(),
    seq: integer().notNull(),
    role: text().notNull(),
    content: text().notNull(),
    at: bigint({ mode: "number" }).notNull(),
    hidden: boolean().default(false).notNull(),
    swipeId: integer("swipe_id"),
  },
  (table) => [
    index("chat_message_chat_idx").using(
      "btree",
      table.chatId.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.chatId],
      foreignColumns: [chat.id],
      name: "chat_message_chat_id_fkey",
    }).onDelete("cascade"),
    unique("chat_message_chat_id_seq_key").on(table.chatId, table.seq),
  ],
);

export const messageSwipe = pgTable(
  "message_swipe",
  {
    messageId: text("message_id").notNull(),
    idx: integer().notNull(),
    content: text().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.messageId],
      foreignColumns: [chatMessage.id],
      name: "message_swipe_message_id_fkey",
    }).onDelete("cascade"),
    primaryKey({ columns: [table.idx, table.messageId], name: "message_swipe_pkey" }),
  ],
);

// The per-character active-chat pointer. NOTE: `character_id` now holds a
// LINEAGE id (the active chat is per character-identity, not per snapshot, so it
// survives edits). Column name kept to avoid an interactive rename.
export const chatActive = pgTable(
  "chat_active",
  {
    userId: text("user_id").notNull(),
    characterId: text("character_id").notNull(),
    chatId: text("chat_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.characterId, table.userId], name: "chat_active_pkey" }),
  ],
);
