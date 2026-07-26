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
 *  2. **Unique, case-insensitively.** A partial `UNIQUE INDEX ON lower(handle)
 *     WHERE handle IS NOT NULL` (migration 0024) arbitrates concurrent claims;
 *     the loser gets a 23505 that surfaces here as `"taken"`. We never
 *     pre-check-then-write and trust the gap — the availability check is UX, the
 *     index is the authority (which is why the claim path runs ONE statement, not
 *     a check followed by an insert).
 */

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { isUniqueViolation } from "@/lib/db/errors";

/**
 * Which of `handles` are already claimed, lowercased — the whole availability
 * question in ONE indexed round trip, whatever the caller wants to know about
 * (the handle being typed AND every suggestion it might fall back to).
 *
 * Two deliberate shapes, both verified with EXPLAIN ANALYZE at 200k rows
 * (20% claimed) — a 29-row dev table seq-scans everything and proves nothing:
 *
 *  • **`lower(handle)` verbatim, never `handle`.** The unique index is functional
 *    and partial (`ON "user" (lower(handle)) WHERE handle IS NOT NULL`), so the
 *    wrapper is load-bearing: comparing bare `handle` turns an Index Scan into a
 *    Seq Scan over every user. No `AND handle IS NOT NULL` is needed to hit the
 *    partial index — `lower()` is strict, so Postgres proves the predicate.
 *  • **`lower(handle)` in the SELECT list, not `handle`.** The comparison key is
 *    the lowercase form; returning it drops a per-row `toLowerCase()` in JS.
 *
 * `inArray` renders `in ($1, …, $n)`, which Postgres rewrites to `= ANY(array)`
 * and index-scans. (An explicit single-array `= ANY(${arr}::text[])` looks
 * tempting for a constant query text, but drizzle expands a JS array in a `sql`
 * template into n placeholders, so it compiles to `ANY(($1,$2)::text[])` — a row
 * expression cast to text[], which Postgres rejects outright. There is also no
 * plan cache to fragment here: these are unnamed statements, re-parsed per call.)
 */
export async function takenHandles(handles: string[]): Promise<Set<string>> {
  if (handles.length === 0) return new Set();
  const lowered = handles.map((h) => h.toLowerCase());
  const rows = await db
    .select({ handle: sql<string>`lower(${user.handle})` })
    .from(user)
    .where(inArray(sql`lower(${user.handle})`, lowered));
  return new Set(rows.map((r) => r.handle));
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
