// Per-user rate limit for the inference endpoint (/api/chat). The prepaid wallet
// caps how much a MANAGED user can spend, but nothing caps request RATE — and
// BYOK users (their own key) have no wallet brake at all, so a single account
// could hammer SillyTavern/the provider and our infra. This is a coarse,
// Postgres-backed fixed-window limiter keyed on the session userId. Admins are
// exempt (checked by the caller). Tunable via env; a window set <= 0 disables it.
//
// Soft cap: count-then-insert isn't atomic, so a tight burst may admit a few over
// the limit — acceptable for an abuse/infra brake (the wallet is the hard money
// gate). Mirrors the lazy CREATE-TABLE pattern in lib/usage-log.ts.

import { and, eq, lt, sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db, chatRateHit } from "../../db/index";
import { numEnv } from "../env-flags";
// Window sizes + the Retry-After derivation live in one pure module (audit #9b):
// the SQL windows below and the retryAfterSec headers derive from the SAME
// constants, so the header can't advertise a window it doesn't enforce.
import {
  MINUTE_WINDOW_MINUTES,
  DAY_WINDOW_DAYS,
  MINUTE_WINDOW_SEC,
  DAY_WINDOW_SEC,
  retryAfterSecFor,
} from "./timing";

// numEnv (not `Number(x) ?? 30`): a typo'd CHAT_RATE_PER_MIN=thirty would be NaN, and
// `minOn = PER_MIN > 0` would read false → the safety brake silently OFF. A deliberate
// `<= 0` (the documented "disable" signal below) still survives, because it's finite.
const PER_MIN = numEnv(process.env.CHAT_RATE_PER_MIN, 30);
const PER_DAY = numEnv(process.env.CHAT_RATE_PER_DAY, 2000);

// chat_rate_hit (+ its index) is owned by drizzle migrations
// (migrations/0000_baseline.sql); the boot-time migrator guarantees it exists.

export type ChatRateResult =
  | { ok: true }
  | { ok: false; scope: "minute" | "day"; limit: number; retryAfterSec: number };

/**
 * Record-and-check one chat turn for `userId`. Returns ok:false (with the scope
 * that tripped) when the per-minute or per-day window is exhausted; otherwise
 * records the hit and returns ok:true. Disabled (always ok) when both limits are
 * <= 0. Best-effort: if the DB check throws, we fail OPEN (allow) so a limiter
 * hiccup never blocks paying users.
 */
export async function checkChatRateLimit(userId: string): Promise<ChatRateResult> {
  const minOn = PER_MIN > 0;
  const dayOn = PER_DAY > 0;
  if (!minOn && !dayOn) return { ok: true };
  try {
    // Keep the table bounded: drop this user's rows older than the day window.
    // make_interval(days => 1) is exactly `interval '1 day'` (calendar/DST day),
    // sourced from DAY_WINDOW_DAYS so the prune, the day count, and the day-scope
    // Retry-After all move together.
    await db
      .delete(chatRateHit)
      .where(
        and(
          eq(chatRateHit.userId, userId),
          lt(chatRateHit.createdAt, sql`now() - make_interval(days => ${DAY_WINDOW_DAYS})`)
        )
      );
    const rows = await db
      .select({
        minute: sql<number>`COUNT(*) FILTER (WHERE created_at > now() - make_interval(mins => ${MINUTE_WINDOW_MINUTES}))::int`,
        day: sql<number>`COUNT(*)::int`,
      })
      .from(chatRateHit)
      .where(eq(chatRateHit.userId, userId));
    const minute = rows[0]?.minute ?? 0;
    const day = rows[0]?.day ?? 0;
    if (minOn && minute >= PER_MIN)
      return { ok: false, scope: "minute", limit: PER_MIN, retryAfterSec: retryAfterSecFor(MINUTE_WINDOW_SEC) };
    if (dayOn && day >= PER_DAY)
      return { ok: false, scope: "day", limit: PER_DAY, retryAfterSec: retryAfterSecFor(DAY_WINDOW_SEC) };
    await db.insert(chatRateHit).values({ userId });
    return { ok: true };
  } catch (err) {
    console.warn("[rate-limit] check failed (allowing):", err);
    return { ok: true };
  }
}
