import { pgTable, index, primaryKey, text, bigint } from "drizzle-orm/pg-core";

// idSetStore-backed chat registries (chat-archive.ts, chat-trash.ts).

export const chatArchive = pgTable(
  "chat_archive",
  {
    userId: text("user_id").notNull(),
    itemId: text("item_id").notNull(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("chat_archive_item_idx").using(
      "btree",
      table.itemId.asc().nullsLast(),
    ),
    primaryKey({ columns: [table.itemId, table.userId], name: "chat_archive_pkey" }),
  ],
);

export const chatDeleted = pgTable(
  "chat_deleted",
  {
    userId: text("user_id").notNull(),
    itemId: text("item_id").notNull(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("chat_deleted_item_idx").using(
      "btree",
      table.itemId.asc().nullsLast(),
    ),
    primaryKey({ columns: [table.itemId, table.userId], name: "chat_deleted_pkey" }),
  ],
);
