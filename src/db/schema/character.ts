import { pgTable, index, primaryKey, check, text, jsonb, bigint, integer } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// character-store.ts / character-archive.ts / character-trust.ts / publish-map.ts

export const characterCard = pgTable(
  "character_card",
  {
    cardId: text("card_id").primaryKey().notNull(),
    card: jsonb().notNull(),
    avatarHash: text("avatar_hash"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    check("character_card_card_obj", sql`jsonb_typeof(card) = 'object'::text`),
  ],
);

// Per-snapshot ownership/entitlement. Identity (what the library lists, what a
// chat belongs to) is the LINEAGE (character_lineage); a pointer just records
// that this user is entitled to resolve this exact immutable cardId — so chats
// pinned to an older snapshot can still load it. Edit/revert/clone add a pointer
// for the new cardId and keep old ones. `tags_override` is superseded by
// character_lineage.tags_override (kept here only for backwards compatibility).
export const characterPointer = pgTable(
  "character_pointer",
  {
    userId: text("user_id").notNull(),
    cardId: text("card_id").notNull(),
    source: text().notNull(),
    tagsOverride: jsonb("tags_override").$type<string[]>(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("character_pointer_user_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.addedAt.desc().nullsFirst(),
    ),
    primaryKey({ columns: [table.cardId, table.userId], name: "character_pointer_pkey" }),
    check(
      "character_pointer_tags_arr",
      sql`(tags_override IS NULL) OR (jsonb_typeof(tags_override) = 'array'::text)`,
    ),
  ],
);

// ── Lineage: the stable per-user identity of "this character" ────────────────
// A lineage survives edits: editing produces a new immutable cardId snapshot and
// MOVES the lineage's currentCardId (history row appended). `id` is a surrogate
// (never derived from a card — the store dedups, so cardId→lineageId is NOT a
// function). lineageId = identity; cardId = bytes. Owned by character-store.ts.
export const characterLineage = pgTable(
  "character_lineage",
  {
    id: text("id").primaryKey().notNull(),
    userId: text("user_id").notNull(),
    currentCardId: text("current_card_id").notNull(),
    source: text().notNull(),
    tagsOverride: jsonb("tags_override").$type<string[]>(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("character_lineage_user_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.addedAt.desc().nullsFirst(),
    ),
    check(
      "character_lineage_tags_arr",
      sql`(tags_override IS NULL) OR (jsonb_typeof(tags_override) = 'array'::text)`,
    ),
  ],
);

// Append-only snapshot chain per lineage (the quiet "previous saves" history).
// PK is (lineageId, seq) — NOT (lineageId, cardId): revert re-points to an
// existing cardId and appends a NEW row, so the same cardId can recur.
export const characterLineageHistory = pgTable(
  "character_lineage_history",
  {
    lineageId: text("lineage_id").notNull(),
    cardId: text("card_id").notNull(),
    seq: integer().notNull(),
    at: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    index("character_lineage_history_lineage_idx").using(
      "btree",
      table.lineageId.asc().nullsLast(),
      table.seq.asc().nullsLast(),
    ),
    primaryKey({
      columns: [table.lineageId, table.seq],
      name: "character_lineage_history_pkey",
    }),
  ],
);

// Optional user-given name for a specific version (lineage + snapshot). Keyed by
// (lineageId, cardId) — NOT by history seq: a label names a VERSION (the bytes),
// and a cardId can recur across history rows (revert re-points to it), so the
// name must follow the snapshot, not the log row. Absent row = unnamed version.
export const characterCardLabel = pgTable(
  "character_card_label",
  {
    lineageId: text("lineage_id").notNull(),
    cardId: text("card_id").notNull(),
    label: text().notNull(),
    at: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    index("character_card_label_lineage_idx").using(
      "btree",
      table.lineageId.asc().nullsLast(),
    ),
    primaryKey({
      columns: [table.lineageId, table.cardId],
      name: "character_card_label_pkey",
    }),
  ],
);

// idSetStore-backed registries (character-archive.ts, character-trust.ts).
// NOTE: `item_id` now holds a LINEAGE id (not a cardId) — archive/trust are
// per-character (lineage) concerns that must survive edits. The physical column
// name is kept (no rename) to avoid drizzle-kit's interactive rename prompt.
export const characterArchive = pgTable(
  "character_archive",
  {
    userId: text("user_id").notNull(),
    itemId: text("item_id").notNull(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("character_archive_item_idx").using(
      "btree",
      table.itemId.asc().nullsLast(),
    ),
    primaryKey({ columns: [table.itemId, table.userId], name: "character_archive_pkey" }),
  ],
);

export const characterImported = pgTable(
  "character_imported",
  {
    userId: text("user_id").notNull(),
    itemId: text("item_id").notNull(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("character_imported_item_idx").using(
      "btree",
      table.itemId.asc().nullsLast(),
    ),
    primaryKey({ columns: [table.itemId, table.userId], name: "character_imported_pkey" }),
  ],
);

// Publish mapping. `source_character_id` now holds the source LINEAGE id (so
// republishing an edited character updates the same mapping row). Column name
// kept to avoid an interactive rename.
export const publishedCharacter = pgTable(
  "published_character",
  {
    sourceUserId: text("source_user_id").notNull(),
    sourceCharacterId: text("source_character_id").notNull(),
    publicId: text("public_id").notNull(),
    publishedAt: bigint("published_at", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.sourceCharacterId, table.sourceUserId],
      name: "published_character_pkey",
    }),
  ],
);
