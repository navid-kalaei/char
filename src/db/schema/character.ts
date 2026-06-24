import { pgTable, index, primaryKey, check, text, jsonb, bigint } from "drizzle-orm/pg-core";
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

// idSetStore-backed registries (character-archive.ts, character-trust.ts).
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
