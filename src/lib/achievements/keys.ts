import { z } from "zod";

/**
 * The achievements — ONE closed set (fragility rule 5), with the copy the toast
 * and the /achievements page both show beside each key. Pure and client-safe:
 * the page, the <Celebrations/> mount and the API body schema all import it.
 *
 * `keys.test.ts` fails when a key literal is spelled anywhere else under src/,
 * so adding one is an edit HERE plus its unlock call site
 * (docs/features/celebrations.md §Achievements). No DB CHECK mirrors this list:
 * a new achievement never needs a migration.
 */
export const ACHIEVEMENT_KEYS = ["first_message", "first_character", "first_image", "first_publish"] as const;

export type AchievementKey = (typeof ACHIEVEMENT_KEYS)[number];

export const AchievementKeySchema = z.enum(ACHIEVEMENT_KEYS);

export interface AchievementDisplay {
  title: string;
  body: string;
  /** An emoji — the toast's `icon` slot takes a string, and the page reuses it. */
  icon: string;
}

export const ACHIEVEMENTS: Record<AchievementKey, AchievementDisplay> = {
  first_message: { title: "It begins", body: "You spoke to your fantasy for the first time.", icon: "💬" },
  first_character: { title: "Brought to life", body: "Your first character is ready and waiting.", icon: "🎭" },
  first_image: { title: "Picture this", body: "You pictured your fantasy. Keep going.", icon: "🖼️" },
  first_publish: { title: "Now showing", body: "Anyone can meet your character now.", icon: "🚀" },
};

/** A stored row as the API and the page see it (one declaration, rule 11). */
export const AchievementRowSchema = z.object({
  key: AchievementKeySchema,
  unlockedAt: z.number().int(),
  seenAt: z.number().int().nullable(),
});
export type AchievementRow = z.infer<typeof AchievementRowSchema>;

export const AchievementsResponseSchema = z.object({ achievements: z.array(AchievementRowSchema) });

export const AchievementsSeenBodySchema = z.object({
  keys: z.array(AchievementKeySchema).min(1).max(ACHIEVEMENT_KEYS.length),
});
