import { pgTable, primaryKey, text, bigint } from "drizzle-orm/pg-core";

// secrets.ts — per-user encrypted secret entries (ST secrets contract).

export const userSecret = pgTable(
  "user_secret",
  {
    userId: text("user_id").notNull(),
    secretKey: text("secret_key").notNull(),
    entryId: text("entry_id").notNull(),
    valueEnc: text("value_enc").notNull(),
    label: text().default("").notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.secretKey, table.userId], name: "user_secret_pkey" }),
  ],
);
