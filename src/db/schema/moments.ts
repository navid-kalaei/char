import { pgTable, primaryKey, text, bigint, integer } from "drizzle-orm/pg-core";

// moments.ts — one row per (user, ask) the first time it SHOWS
// (docs/features/celebrations.md §Server-owned moments). `key` is the closed
// union in src/lib/moments/keys.ts — no DB CHECK on purpose, so a new ask is a
// code change, never a migration. The row IS the dismissal policy's memory:
// `shown_count` / `last_shown_at` bound the re-shows, `dismissed_at` /
// `clicked_at` end them forever (the first answer sticks). Absent row = never
// shown. No FK onto the Better-Auth `user` table (house convention, see
// achievements.ts); the account-deletion executor purges the rows instead
// (lib/auth/account-cleanup.ts). All instants are epoch ms.

export const userMoment = pgTable(
  "user_moment",
  {
    userId: text("user_id").notNull(),
    key: text().notNull(),
    shownCount: integer("shown_count").default(0).notNull(),
    firstShownAt: bigint("first_shown_at", { mode: "number" }),
    lastShownAt: bigint("last_shown_at", { mode: "number" }),
    dismissedAt: bigint("dismissed_at", { mode: "number" }),
    clickedAt: bigint("clicked_at", { mode: "number" }),
  },
  (table) => [
    // The PK doubles as the only index the reads need (`WHERE user_id = $1`).
    primaryKey({ columns: [table.userId, table.key], name: "user_moment_pkey" }),
  ],
);
