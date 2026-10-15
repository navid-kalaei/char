import { pgTable, primaryKey, text, bigint } from "drizzle-orm/pg-core";

// achievements.ts — one row per (user, achievement) the moment it is unlocked
// (docs/features/celebrations.md §Achievements). `key` is the closed union in
// src/lib/achievements/keys.ts — no DB CHECK on purpose, so a new achievement is
// a code change, never a migration. `seen_at` null = not yet celebrated on the
// client. No FK onto the Better-Auth `user` table (no app table has one: the
// auth schema is excluded from drizzle-kit's diff); the account-deletion
// executor purges the rows instead (lib/auth/account-cleanup.ts).

export const userAchievement = pgTable(
  "user_achievement",
  {
    userId: text("user_id").notNull(),
    key: text().notNull(),
    unlockedAt: bigint("unlocked_at", { mode: "number" }).notNull(),
    seenAt: bigint("seen_at", { mode: "number" }),
  },
  (table) => [
    // The PK doubles as the only index both reads need (`WHERE user_id = $1`).
    primaryKey({ columns: [table.userId, table.key], name: "user_achievement_pkey" }),
  ],
);
