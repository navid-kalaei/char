import {
  pgTable,
  index,
  uniqueIndex,
  foreignKey,
  text,
  integer,
  boolean,
  bigint,
  jsonb,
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
    // Humane URL alias (short-id.ts): the [entityId] segment of
    // /api/chats/[id]/memory/[entityId]. The UUID PK stays the internal key.
    // This table has no user_id (see the header), so resolution goes through the
    // owned parent chat — a foreign ref 404s exactly like an unknown one.
    shortId: text("short_id").notNull(),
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
    uniqueIndex("chat_memory_entity_short_id_uq").on(table.shortId),
    // Backstop for the extraction-write race (fragility sweep 2026-07-19 #9):
    // app-level dedup (normName + aliases in applyExtraction) is richer than any
    // index can express, but two rows with the IDENTICAL raw name are always the
    // same entity to the app, so the DB refuses them. Writers handle the
    // conflict (on-conflict / 23505→409), never crash on it.
    uniqueIndex("chat_memory_entity_chat_name_key").using(
      "btree",
      table.chatId.asc().nullsLast(),
      table.name.asc().nullsLast(),
    ),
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

// Scene-state snapshots (roadmap P2). Append-only, seq-keyed: the extraction
// pass writes one row per committed chunk (seq = chunk end - 1) and a manual
// override (Memory drawer / the "(scene: …)" verb) writes one at the current
// message count. Current scene = ORDER BY seq DESC, created_at DESC LIMIT 1.
// Rollback on edit/swipe/truncate deletes rows with seq >= index — ALL origins
// (a scene is positional: an override at seq 40 is meaningless after
// truncating to 20), instantly restoring the prior snapshot. Same isolation
// pattern as chat_memory_entity: chat_id FK CASCADE, no user_id — scoped
// transitively via chat.user_id (every read/write resolves ownership first).
export const chatSceneState = pgTable(
  "chat_scene_state",
  {
    id: text().primaryKey().notNull(),
    chatId: text("chat_id").notNull(),
    // Message index (seq) this snapshot derives from — the rollback key.
    seq: integer().notNull(),
    // 'extracted' | 'user'. Unlike entities, user rows do NOT survive rollback.
    origin: text().default("extracted").notNull(),
    // SceneStateSchema-validated payload (src/lib/memory/chat-memory-entities.ts):
    // { location?, time?, inProgress?, present: string[], note? }.
    scene: jsonb().$type<Record<string, unknown>>().notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("chat_scene_state_chat_seq_idx").using(
      "btree",
      table.chatId.asc().nullsLast(),
      table.seq.desc().nullsFirst(),
    ),
    foreignKey({
      columns: [table.chatId],
      foreignColumns: [chat.id],
      name: "chat_scene_state_chat_id_fkey",
    }).onDelete("cascade"),
  ],
);
