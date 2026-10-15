import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db, userAchievement } from "@/db";
import { nowMs } from "@/lib/now";
import { reportError } from "@/lib/report-error";
import { AchievementRowSchema, type AchievementKey, type AchievementRow } from "@/lib/achievements/keys";

/**
 * The achievement store (docs/features/celebrations.md §Achievements). Every
 * read and write is scoped by `userId` (hygiene rule 6).
 *
 * `unlockAchievement` is the ONE unlock seam, called from a server moment AFTER
 * its write committed (first user message, cast member ready, studio image
 * stored, character published) — never from the client. It is best-effort by
 * contract: a failure is reported and returns `false`, so it can never fail the
 * action that earned it. No backfill: an existing user unlocks on their next
 * action.
 */
export async function unlockAchievement(userId: string, key: AchievementKey): Promise<boolean> {
  try {
    const rows = await db
      .insert(userAchievement)
      .values({ userId, key, unlockedAt: nowMs() })
      .onConflictDoNothing()
      .returning({ key: userAchievement.key });
    return rows.length > 0;
  } catch (err) {
    reportError("achievements.unlock", err, { userId, key });
    return false;
  }
}

/** The user's unlocked rows, oldest first — the celebration order. */
export async function listAchievements(userId: string): Promise<AchievementRow[]> {
  const rows = await db
    .select({ key: userAchievement.key, unlockedAt: userAchievement.unlockedAt, seenAt: userAchievement.seenAt })
    .from(userAchievement)
    .where(eq(userAchievement.userId, userId))
    .orderBy(asc(userAchievement.unlockedAt));
  // `key` is text in the DB: parse at the boundary (rule 4) so a key retired
  // from the union is skipped, never rendered or crashed on.
  return rows.flatMap((row) => {
    const parsed = AchievementRowSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Stamp `seen_at` once on the user's own unseen rows; returns how many changed. */
export async function markAchievementsSeen(userId: string, keys: AchievementKey[]): Promise<number> {
  if (keys.length === 0) return 0;
  const rows = await db
    .update(userAchievement)
    .set({ seenAt: nowMs() })
    .where(and(eq(userAchievement.userId, userId), inArray(userAchievement.key, keys), isNull(userAchievement.seenAt)))
    .returning({ key: userAchievement.key });
  return rows.length;
}

/** Account deletion (lib/auth/account-cleanup.ts): the rows go with the account. */
export async function deleteAchievementsForUser(userId: string): Promise<number> {
  const rows = await db.delete(userAchievement).where(eq(userAchievement.userId, userId)).returning({ key: userAchievement.key });
  return rows.length;
}
