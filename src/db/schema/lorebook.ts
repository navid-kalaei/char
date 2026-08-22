import {
  pgTable,
  index,
  uniqueIndex,
  foreignKey,
  primaryKey,
  text,
  integer,
  boolean,
  bigint,
} from "drizzle-orm/pg-core";
import { characterLineage } from "./character";

// lorebooks.ts — lorebook + entries (FK CASCADE) + character junction.

export const lorebook = pgTable(
  "lorebook",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts): what /lorebooks/[id] shows. UUID PK stays
    // internal; UUID URLs 308 to the short form. Resolution is userId-scoped.
    shortId: text("short_id").notNull(),
    userId: text("user_id").notNull(),
    name: text().notNull(),
    description: text().default("").notNull(),
    globallyEnabled: boolean("globally_enabled").default(false).notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    uniqueIndex("lorebook_short_id_uq").on(table.shortId),
    index("lorebook_user_idx").using("btree", table.userId.asc().nullsLast()),
  ],
);

export const lorebookEntry = pgTable(
  "lorebook_entry",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts): the [entryId] segment of
    // /api/lorebooks/[id]/entries/[entryId]. The UUID PK stays the internal key.
    // This table has no user_id, so resolution goes through the owned parent
    // lorebook — a foreign ref 404s exactly like an unknown one.
    shortId: text("short_id").notNull(),
    lorebookId: text("lorebook_id").notNull(),
    title: text().default("").notNull(),
    // Live DB default is the single-empty-string array '{""}' — matched exactly
    // so the schema is byte-identical to reality (empty-diff gate).
    keys: text().array().default([""]).notNull(),
    secondaryKeys: text("secondary_keys").array().default([""]).notNull(),
    selectiveLogic: integer("selective_logic").default(0).notNull(),
    useProbability: boolean("use_probability").default(false).notNull(),
    probability: integer().default(100).notNull(),
    content: text().default("").notNull(),
    constant: boolean().default(false).notNull(),
    priority: integer().default(100).notNull(),
    position: integer().default(0).notNull(),
    depth: integer().default(4).notNull(),
    scanDepth: integer("scan_depth").default(4).notNull(),
    enabled: boolean().default(true).notNull(),
    caseInsensitive: boolean("case_insensitive").default(true).notNull(),
    matchWholeWord: boolean("match_whole_word").default(true).notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    uniqueIndex("lorebook_entry_short_id_uq").on(table.shortId),
    index("lorebook_entry_book_idx").using(
      "btree",
      table.lorebookId.asc().nullsLast(),
    ),
    foreignKey({
      columns: [table.lorebookId],
      foreignColumns: [lorebook.id],
      name: "lorebook_entry_lorebook_id_fkey",
    }).onDelete("cascade"),
  ],
);

export const lorebookCharacter = pgTable(
  "lorebook_character",
  {
    lorebookId: text("lorebook_id").notNull(),
    characterId: text("character_id").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.lorebookId],
      foreignColumns: [lorebook.id],
      name: "lorebook_character_lorebook_id_fkey",
    }).onDelete("cascade"),
    // The character end, FK'd since 0065. Only the book end had one, so
    // deleting a CHARACTER leaked its junction rows on every delete —
    // `deleteLineage` cleans history and labels but never touched this table.
    foreignKey({
      columns: [table.characterId],
      foreignColumns: [characterLineage.id],
      name: "lorebook_character_character_fkey",
    }).onDelete("cascade"),
    primaryKey({
      columns: [table.characterId, table.lorebookId],
      name: "lorebook_character_pkey",
    }),
  ],
);
