import { z } from "zod";
import { AchievementRowSchema } from "@/lib/achievements/keys";

/**
 * Server-owned moments (docs/features/celebrations.md §Server-owned moments):
 * the closed set of ASK keys the server decides eligibility for, the policy
 * constants, and the wire shapes of `GET /api/moments` and
 * `POST /api/moments/[key]`. Pure and client-safe: the <Moments/> mount parses
 * the response with these, the routes validate with them, the store applies
 * the policy from them — ONE declaration each (fragility rules 3, 5, 11).
 *
 * `keys.test.ts` fails when a key literal is spelled anywhere else under src/
 * except inside a `stampMoment(…)` call, so adding a key is an edit HERE plus
 * its value gate (`store.ts`) and its requester (`moments.tsx`), both keyed
 * maps the union makes exhaustive.
 */
export const MOMENT_KEYS = ["discord_ask"] as const;
export type MomentKey = (typeof MOMENT_KEYS)[number];
/** The one key a non-moment module may name (the shell's nav label reads its membership cache). */
export const DISCORD_ASK_KEY = "discord_ask" satisfies MomentKey;
export const MomentKeySchema = z.enum(MOMENT_KEYS);

/** An unanswered ask may show again this many days after it last showed… */
export const ASK_RESHOW_DAYS = 7;
/** …and at most this many times in total. "No thanks" / Join end it forever. */
export const ASK_MAX_SHOWS = 2;
/** An ask's "already in" answer (Discord guild membership) is re-read at most this often. */
export const MEMBER_RECHECK_DAYS = 7;

/** What the client reports about an ask: it showed, was declined, or was taken. */
export const MomentActionSchema = z.enum(["shown", "dismissed", "clicked"]);
export type MomentAction = z.infer<typeof MomentActionSchema>;
export const MomentActionBodySchema = z.object({ action: MomentActionSchema });

/** `GET /api/moments`: everything the slot may show, in one request per navigation. */
export const MomentsResponseSchema = z.object({
  achievements: z.array(AchievementRowSchema),
  asks: z.array(z.object({ key: MomentKeySchema })),
});
export type MomentsResponse = z.infer<typeof MomentsResponseSchema>;
