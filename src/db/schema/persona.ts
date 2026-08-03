import {
  pgTable,
  index,
  uniqueIndex,
  foreignKey,
  text,
  integer,
  bigint,
} from "drizzle-orm/pg-core";
import { bytea } from "./avatar";

// personas.ts — persona + per-user active/default pref (FK SET NULL).

export const persona = pgTable(
  "persona",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts): what /personas/[id] shows. UUID PK stays
    // internal; UUID URLs 308 to the short form. Resolution is userId-scoped.
    shortId: text("short_id").notNull(),
    userId: text("user_id").notNull(),
    name: text().notNull(),
    description: text().default("").notNull(),
    title: text().default("").notNull(),
    position: integer().default(0).notNull(),
    depth: integer().default(2).notNull(),
    role: integer().default(0).notNull(),
    lorebook: text().default("").notNull(),
    avatarPath: text("avatar_path"),
    // Persona avatar bytes (fragility audit #16 — moved off local disk). Per-user
    // by construction (lives on the user-scoped persona row); `avatar_path` is the
    // served-URL string the frontend reads. Nullable until backfilled/uploaded.
    avatarBlob: bytea("avatar_blob"),
    // "Use this persona" provenance (community §3.4, dormant until slice 3b):
    // set when this persona was copied from a published one; `based_on_seq` is
    // the version copied, compared against `current_seq` for the update offer.
    basedOnPublicId: text("based_on_public_id"),
    basedOnSeq: integer("based_on_seq"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    uniqueIndex("persona_short_id_uq").on(table.shortId),
    index("persona_user_idx").using("btree", table.userId.asc().nullsLast()),
  ],
);

export const personaPref = pgTable(
  "persona_pref",
  {
    userId: text("user_id").primaryKey().notNull(),
    activeId: text("active_id"),
    defaultId: text("default_id"),
  },
  (table) => [
    foreignKey({
      columns: [table.activeId],
      foreignColumns: [persona.id],
      name: "persona_pref_active_id_fkey",
    }).onDelete("set null"),
    foreignKey({
      columns: [table.defaultId],
      foreignColumns: [persona.id],
      name: "persona_pref_default_id_fkey",
    }).onDelete("set null"),
  ],
);
