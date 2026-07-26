/**
 * The handle store — the ONLY place `user.handle` is written.
 *
 * Two guarantees, both structural rather than procedural
 * (`docs/roadmap/community/architecture.md` §2):
 *
 *  1. **Set-once.** The UPDATE carries `WHERE handle IS NULL`, so a second claim
 *     matches zero rows however it arrives (retry, double-submit, two replicas).
 *     There is no read-then-write window and no rename path — not here, not in
 *     admin. Callers outside this module cannot write the column at all: it is
 *     declared `input: false` in Better Auth, so `POST /api/auth/update-user` and
 *     sign-up field smuggling are both rejected before reaching the DB.
 *  2. **Unique, case-insensitively.** A `UNIQUE INDEX ON lower(handle)`
 *     (migration 0024) arbitrates concurrent claims; the loser gets a 23505 that
 *     surfaces here as `"taken"`. We never pre-check-then-write and trust the gap.
 */

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { isUniqueViolation } from "@/lib/db/errors";

/** Case-insensitive existence check over the `lower(handle)` unique index. */
export async function isHandleAvailable(handle: string): Promise<boolean> {
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .where(sql`lower(${user.handle}) = ${handle.toLowerCase()}`)
    .limit(1);
  return rows.length === 0;
}

/**
 * Narrow `candidates` to the ones nobody holds, preserving order, in ONE query —
 * used to make "@x is taken, try…" suggestions that are actually claimable.
 */
export async function filterAvailableHandles(
  candidates: string[],
  limit: number
): Promise<string[]> {
  if (candidates.length === 0) return [];
  const lowered = candidates.map((c) => c.toLowerCase());
  const rows = await db
    .select({ handle: user.handle })
    .from(user)
    .where(inArray(sql`lower(${user.handle})`, lowered));
  const taken = new Set(rows.map((r) => r.handle?.toLowerCase()));
  return candidates.filter((c) => !taken.has(c.toLowerCase())).slice(0, limit);
}

export type ClaimResult =
  | { ok: true; handle: string }
  /** Someone else holds it (or holds a case variant of it). */
  | { ok: false; reason: "taken" }
  /** This user already has a handle — permanent, so there is nothing to do. */
  | { ok: false; reason: "already_set" };

/**
 * Claim `handle` for `userId`, optionally updating the display name in the same
 * statement (`user.name` is the existing mutable Better Auth column — §2 adds no
 * display-name column). `handle` must already be schema-validated + normalized by
 * `HandleSchema`; this function enforces ownership and uniqueness, not syntax.
 *
 * NOTE for callers: the session cookie cache (5 min, `auth.ts`) still holds the
 * pre-claim user after this returns, so an HTTP caller must expire it or the
 * onboarding gate keeps firing — see the route.
 */
export async function claimHandle(
  userId: string,
  handle: string,
  displayName?: string
): Promise<ClaimResult> {
  const set = displayName ? { handle, name: displayName } : { handle };
  try {
    const rows = await db
      .update(user)
      .set(set)
      .where(and(eq(user.id, userId), isNull(user.handle)))
      .returning({ handle: user.handle });
    const row = rows[0];
    // Zero rows = the WHERE didn't match = this user's handle was already set.
    if (!row?.handle) return { ok: false, reason: "already_set" };
    return { ok: true, handle: row.handle };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, reason: "taken" };
    throw err;
  }
}
