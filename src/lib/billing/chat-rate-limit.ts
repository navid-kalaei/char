// Per-user rate limit for the inference endpoint (/api/chat). The prepaid wallet
// caps how much a MANAGED user can spend, but nothing caps request RATE — and
// BYOK users (their own key) have no wallet brake at all, so a single account
// could hammer the provider and our infra. Admins are exempt (checked by the
// caller). Tunable via env; a limit set <= 0 disables that window.
//
// The mechanism now lives in the shared limiter (../rate-limit.ts) so that chat,
// chat-import and chat-export can each have their OWN budget instead of silently
// sharing one — this module is just /api/chat's limits and its bucket. Behavior for
// /api/chat is unchanged: same table, same windows, same soft-cap/fail-open
// semantics, and the `chat` bucket is the column default, so rows written before
// the bucket column existed still count exactly as they did.

import { numEnv } from "@/lib/env-flags";
import { checkRateLimit, type RateResult } from "@/lib/rate-limit";

// numEnv (not `Number(x) ?? 30`): a typo'd CHAT_RATE_PER_MIN=thirty would be NaN, and
// `minOn = PER_MIN > 0` would read false → the safety brake silently OFF. A deliberate
// `<= 0` (the documented "disable" signal) still survives, because it's finite.
const PER_MIN = numEnv(process.env.CHAT_RATE_PER_MIN, 30);
const PER_DAY = numEnv(process.env.CHAT_RATE_PER_DAY, 2000);

/** Kept as an alias so existing call sites (prepare-chat-turn.ts) don't churn. */
export type ChatRateResult = RateResult;

/**
 * Record-and-check one chat turn for `userId`. Returns ok:false (with the scope
 * that tripped) when the per-minute or per-day window is exhausted; otherwise
 * records the hit and returns ok:true.
 */
export async function checkChatRateLimit(userId: string): Promise<ChatRateResult> {
  return checkRateLimit({ bucket: "chat", subject: userId, perMin: PER_MIN, perDay: PER_DAY });
}
