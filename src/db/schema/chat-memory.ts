import {
  pgTable,
  index,
  foreignKey,
  text,
  integer,
  boolean,
  bigint,
} from "drizzle-orm/pg-core";

import { chat } from "./chat";

// chat-memory-entities.ts — the per-chat dynamic "entity store" (P3 memory tier).
//
// Episodic, conversation-scoped facts the extraction pass writes from the chat
// (characters/locations/facts that emerge in ONE session). Isolation follows the
// chat_message pattern: a `chat_id` FK with ON DELETE CASCADE and NO `user_id`
// column — every row is scoped transitively through chat.user_id, so any direct
// query MUST resolve the chat under the caller's userId first (see
// src/lib/chat-memory-entities.ts, which gates every read/write on ownership).

export const chatMemoryEntity = pgTable(
  "chat_memory_entity",
  {
    id: text().primaryKey().notNull(),
    chatId: text("chat_id").notNull(),
    // 'character' | 'location' | 'fact' (room for 'item'|'faction' later).
    type: text().notNull(),
    name: text().notNull(),
    // Surface forms; become trigger keys alongside `name` when injected.
    aliases: text().array().default([]).notNull(),
    // Evolving canonical description (injected as the entry content).
    description: text().default("").notNull(),
    // Current status / mutable attributes (where they are, relationship, etc.).
    state: text().default("").notNull(),
    // Never auto-evict; also implies always-include (constant) on injection.
    pinned: boolean().default(false).notNull(),
    // Priority + eviction ranking.
    salience: integer().default(100).notNull(),
    // 'extracted' (derived, rolled back on edit/swipe/truncate) | 'user'
    // (captured/edited by hand — survives derived-memory invalidation).
    origin: text().default("extracted").notNull(),
    // Message index (seq) this was extracted from — the rollback key. Null for
    // user-captured entities not tied to a specific turn.
    sourceSeq: integer("source_seq"),
    firstSeenSeq: integer("first_seen_seq"),
    lastSeenSeq: integer("last_seen_seq"),
    // lineageId if this entity was promoted UP to a real character card
    // (one-directional marker; the entity stays in the chat).
    promotedTo: text("promoted_to"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("chat_memory_entity_chat_idx").using(
      "btree",
      table.chatId.asc().nullsLast(),
    ),
    index("chat_memory_entity_chat_type_idx").using(
      "btree",
      table.chatId.asc().nullsLast(),
      table.type.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.chatId],
      foreignColumns: [chat.id],
      name: "chat_memory_entity_chat_id_fkey",
    }).onDelete("cascade"),
  ],
);
