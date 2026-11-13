import { sql } from "drizzle-orm";
import { characterCard, characterLineage } from "./character";
import {
  pgTable,
  index,
  foreignKey,
  unique,
  uniqueIndex,
  primaryKey,
  text,
  integer,
  bigint,
  boolean,
  check,
} from "drizzle-orm/pg-core";

// chats.ts — chat tree. FK CASCADE down chat → chat_message → message_swipe.

export const chat = pgTable(
  "chat",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts): the [chatId] segment of /chat/[id]/[chatId].
    // The UUID PK stays the internal key (advisory locks, FKs, APIs); UUID URLs
    // 308 to the short form. Globally unique, resolution is userId-scoped.
    shortId: text("short_id").notNull(),
    userId: text("user_id").notNull(),
    // The PINNED snapshot this chat composes against (immutable cardId). Editing
    // the character never disturbs a running chat — it stays on this snapshot.
    characterId: text("character_id").notNull(),
    // Which character (identity), stable across edits. Groups a character's chats
    // and drives "use latest" (shown when characterId !== lineage.currentCardId).
    // NOT NULL since 0061, and FK-backed since 0065: a chat without a resolvable
    // character cannot be addressed (`/chats/<characterRef>/<chatRef>`), so the
    // dangling state was never renderable — it just failed quietly. Deleting a
    // character with "also delete chats" cascades here; the `?keep=chats` door
    // tombstones the lineage instead, so kept chats keep resolving.
    lineageId: text("lineage_id").notNull(),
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
    // Per-chat reply-length override (visible tokens). NULL = inherit the user's
    // connection.maxTokens; 0 = "model max" (bounded by REPLY_TOKENS_CEILING).
    // Resolved per turn by resolveReplyCap (billing/reply-cap.ts).
    replyTokensOverride: integer("reply_tokens_override"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
    // Optimistic-concurrency guard for the metadata row (item #15). Every
    // writeChatMeta bumps it and CAS-checks the prior value, so a metadata write
    // can't blind-clobber a concurrent one. Under the per-chat advisory lock this
    // never fires; it's the durable backstop that makes "no blind clobber" hold
    // structurally, not just by lock convention.
    version: integer().default(0).notNull(),
    // SHA-256 of the bytes of the SillyTavern .jsonl this chat was imported from.
    // NULL for every natively-created chat, so it doubles as "was this imported?".
    // Unique per user (partial index below) — re-dropping the same file on the
    // import screen is reported as "already imported" instead of silently making a
    // second copy. NOTE deleteChat is a SOFT delete (chat_deleted registry, the row
    // survives), so re-importing a file whose chat was deleted would collide here
    // forever; createImportedChat releases the dead row's hash (sets it NULL) inside
    // the same transaction. See src/lib/chat-import/commit.ts.
    sourceHash: text("source_hash"),
    // Community slice 4b (architecture §3.2 "Fork"): where this chat was forked
    // from, and at which frozen seq the copied transcript stops. NULL on every
    // natively-started chat. No FK — the source publication may be tombstoned
    // (the provenance link then renders the stub, which is the point of a
    // tombstone). Written ONCE by the fork path and never touched again: the
    // chats.ts upsert (`writeChatMeta`) deliberately omits both columns from its
    // `set:` list, so no ordinary chat write can clear them.
    forkedFromPublishedChatId: text("forked_from_published_chat_id"),
    forkedFromSeq: integer("forked_from_seq"),
    // Private (zero-access) chat — docs/roadmap/engineering/private-encrypted-chats.md §5.1. Written
    // ONCE at creation and absent from writeChatMeta's `set:` list, so no chat
    // write can flip it: a chat is private from birth or it never is (going
    // private is copy-then-hard-delete, never an in-place conversion). Read it
    // through isPrivateChat() (lib/chat/private-chat.ts) — that predicate is
    // what every plaintext sink branches on.
    private: boolean().default(false).notNull(),
    // The chat's data key, wrapped client-side by the user's master key. The
    // server stores it and can never open it. NULL on every non-private chat.
    wrappedDek: text("wrapped_dek"),
  },
  (table) => [
    foreignKey({
      columns: [table.lineageId],
      foreignColumns: [characterLineage.id],
      name: "chat_lineage_fkey",
    }).onDelete("cascade"),
    // The PINNED snapshot. NO ACTION on purpose: a chat composes against this
    // exact card forever, so deleting it would silently change what the
    // conversation means. The card is immutable and shared, so nothing legitimate
    // needs to.
    foreignKey({
      columns: [table.characterId],
      foreignColumns: [characterCard.cardId],
      name: "chat_card_fkey",
    }),
    uniqueIndex("chat_short_id_uq").on(table.shortId),
    index("chat_user_char_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.characterId.asc().nullsLast(),
    ),
    index("chat_user_idx").using("btree", table.userId.asc().nullsLast()),
    // Partial: only imported chats carry a hash, and two users may legitimately
    // import the very same file.
    // Partial: the per-user private-chat count (the abuse ceiling) and the
    // "does this account hold private chats" check read only private rows.
    index("chat_user_private_idx").on(table.userId).where(sql`${table.private}`),
    uniqueIndex("chat_user_source_hash_key")
      .on(table.userId, table.sourceHash)
      .where(sql`${table.sourceHash} IS NOT NULL`),
    // A private chat cannot exist without its wrapped data key (slice 2).
    // Added NOT VALID in 0108 (hand-edited — drizzle cannot emit it): it binds
    // every new/updated row, and tolerates slice-1 dev rows created before keys.
    check("chat_private_wrapped_dek_ck", sql`NOT ${table.private} OR ${table.wrappedDek} IS NOT NULL`),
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

// Durable queue for MEMORY BACKFILL work on a chat (src/lib/memory-jobs.ts).
//
// Why a queue at all: importing a 1000-message history means embedding every
// message (local, free, but CPU-heavy) and — if the user opts in — dozens of
// metered extractor calls. Doing that inline in the import request would spike the
// server and lose everything on a crash. So the request only ENQUEUES; a worker
// (startMemoryBackfillLoop, instrumentation-node.ts) drains it in bounded slices
// with retry + backoff.
//
// Restartability is free: the chat's memory POINTERS (extracted_through /
// summarised_through / vector_indexed_through) are the progress cursor, so a job
// that dies mid-way simply resumes from the pointer. Nothing is done twice —
// commitExtraction's CAS and the wallet's (source, ref_id) unique key already make
// the underlying work idempotent, so a retry can never double-bill.
export const chatMemoryJob = pgTable(
  "chat_memory_job",
  {
    id: text().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    chatId: text("chat_id").notNull(),
    /** MemoryJobKind — "vector_backfill" | "memory_backfill". */
    kind: text().notNull(),
    /** MemoryJobStatus — "queued" | "running" | "done" | "failed". */
    status: text().default("queued").notNull(),
    attempts: integer().default(0).notNull(),
    /** Backoff gate: the worker only leases rows whose time has come. */
    nextAttemptAt: bigint("next_attempt_at", { mode: "number" }).notNull(),
    /** Sanitized reason for the last failure — surfaced in the Memory drawer. */
    lastError: text("last_error"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.chatId],
      foreignColumns: [chat.id],
      name: "chat_memory_job_chat_id_fkey",
    }).onDelete("cascade"),
    // The worker's lease query: oldest due job first.
    index("chat_memory_job_lease_idx").using(
      "btree",
      table.status.asc().nullsLast(),
      table.nextAttemptAt.asc().nullsLast(),
    ),
    index("chat_memory_job_user_idx").using("btree", table.userId.asc().nullsLast()),
    // At most ONE live job per (chat, kind) — makes enqueue idempotent, so
    // double-clicking "Build memory" cannot queue the work twice.
    uniqueIndex("chat_memory_job_live_key")
      .on(table.chatId, table.kind)
      .where(sql`${table.status} IN ('queued', 'running')`),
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
    // Both ends FK'd since 0065: this is a POINTER table, so a row outliving
    // either end is pure garbage — and it did, silently, until the cascade
    // existed (0061's chat delete left seven of them behind).
    foreignKey({
      columns: [table.chatId],
      foreignColumns: [chat.id],
      name: "chat_active_chat_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.characterId],
      foreignColumns: [characterLineage.id],
      name: "chat_active_character_fkey",
    }).onDelete("cascade"),
    primaryKey({ columns: [table.characterId, table.userId], name: "chat_active_pkey" }),
  ],
);
