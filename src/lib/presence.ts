import { eq, sql } from "drizzle-orm";
import { db } from "../db/index";
// `user` is Better-Auth-owned (excluded from the schema barrel + drizzle-kit's
// diff) but still has a typed handle here for the query builder.
import { user } from "../db/schema/auth";

/**
 * Lightweight user presence ("online now"). `touchUser` is called from the
 * session resolver on every authenticated request, so it must be cheap: an
 * in-memory throttle collapses the firehose of calls into at most one DB write
 * per user per THROTTLE_MS. The write is fire-and-forget — presence is best-
 * effort and must never delay or fail a real request.
 *
 * The persisted column (user.lastActiveAt) is what the admin reads, so presence
 * survives restarts and would work across instances; the throttle map is just a
 * per-process write-rate guard, not the source of truth.
 */

const THROTTLE_MS = 60_000; // at most one write per user per minute
const lastWrite = new Map<string, number>();

/** Window within which a user counts as "online". Exported so the admin agrees. */
export const ONLINE_WINDOW_MS = 5 * 60_000;

export function touchUser(userId: string): void {
  const now = Date.now();
  const prev = lastWrite.get(userId) ?? 0;
  if (now - prev < THROTTLE_MS) return;
  lastWrite.set(userId, now);

  // Keep the throttle map from growing without bound on a long-lived process.
  if (lastWrite.size > 5000) {
    for (const [id, ts] of lastWrite) {
      if (now - ts > THROTTLE_MS) lastWrite.delete(id);
    }
  }

  void db
    .update(user)
    .set({ lastActiveAt: sql`now()` })
    .where(eq(user.id, userId))
    .catch((err) => {
      // Roll back the throttle stamp so the next request retries the write.
      lastWrite.delete(userId);
      console.warn("[presence] lastActiveAt update failed", err?.message ?? err);
    });
}
