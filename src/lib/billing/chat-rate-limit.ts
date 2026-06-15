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

import { pgPool } from "../auth/db";

const PER_MIN = Number(process.env.CHAT_RATE_PER_MIN ?? 30);
const PER_DAY = Number(process.env.CHAT_RATE_PER_DAY ?? 2000);

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS chat_rate_hit (
    user_id    TEXT        NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
const CREATE_IDX = `
  CREATE INDEX IF NOT EXISTS chat_rate_hit_user_created_idx
    ON chat_rate_hit (user_id, created_at DESC)`;

let ensurePromise: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await pgPool.query(CREATE_TABLE);
      await pgPool.query(CREATE_IDX);
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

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
    await ensureTable();
    // Keep the table bounded: drop this user's rows older than the day window.
    await pgPool.query(
      `DELETE FROM chat_rate_hit WHERE user_id = $1 AND created_at < now() - interval '1 day'`,
      [userId]
    );
    const { rows } = await pgPool.query<{ minute: number; day: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE created_at > now() - interval '1 minute')::int AS minute,
         COUNT(*)::int AS day
       FROM chat_rate_hit WHERE user_id = $1`,
      [userId]
    );
    const minute = rows[0]?.minute ?? 0;
    const day = rows[0]?.day ?? 0;
    if (minOn && minute >= PER_MIN) return { ok: false, scope: "minute", limit: PER_MIN, retryAfterSec: 60 };
    if (dayOn && day >= PER_DAY) return { ok: false, scope: "day", limit: PER_DAY, retryAfterSec: 3600 };
    await pgPool.query(`INSERT INTO chat_rate_hit (user_id) VALUES ($1)`, [userId]);
    return { ok: true };
  } catch (err) {
    console.warn("[rate-limit] check failed (allowing):", err);
    return { ok: true };
  }
}
