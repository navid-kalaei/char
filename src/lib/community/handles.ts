/**
 * The handle store — the ONLY place `user.handle` is written. Set-once and
 * case-insensitively unique, both structurally rather than procedurally; the
 * invariant and its two mechanisms are documented ONCE, in
 * `docs/architecture/auth.md` §13 ("The permanent @handle"). Don't restate them
 * here — a second copy of an invariant's explanation drifts exactly like a second
 * copy of a constant.
 *
 * What matters at THIS call site: the availability check is UX, the unique index is
 * the authority. That's why the claim path is one statement, never a check followed
 * by a write.
 */

import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { isUniqueViolation } from "@/lib/db/errors";
import { refreshSearchTextForUser } from "@/lib/discover/search-text";

/**
 * Which of `handles` are already claimed, lowercased — the whole availability
 * question in ONE indexed round trip, whatever the caller wants to know about
 * (the handle being typed AND every suggestion it might fall back to).
 *
 * **Memory is bounded by the INPUT, not by the table.** `lower(handle)` is UNIQUE,
 * so the result set can never exceed `handles.length` rows of one short text
 * column each — there is no shape of this query that streams the user table into
 * the heap. Today's only caller passes at most 7 (the typed handle + up to six
 * suggestions).
 *
 * Three deliberate shapes, all measured with EXPLAIN ANALYZE at 200k rows
 * (20% claimed) — a 29-row dev table seq-scans everything and proves nothing:
 *
 *  • **`lower(handle)` verbatim, never `handle`.** The unique index is functional
 *    and partial (`ON "user" (lower(handle)) WHERE handle IS NOT NULL`), so the
 *    wrapper is load-bearing: comparing bare `handle` turns an Index Scan into a
 *    Seq Scan over every user. No `AND handle IS NOT NULL` is needed to hit the
 *    partial index — `lower()` is strict, so Postgres proves the predicate.
 *  • **`lower(handle)` in the SELECT list, not `handle`.** The comparison key is
 *    the lowercase form; returning it drops a per-row `toLowerCase()` in JS.
 *  • **`= ANY($1::text[])` via `sql.param`, NOT `inArray`.** `inArray` renders
 *    `in ($1, …, $n)`: n bind parameters, and query text that changes with n.
 *    Measured at 200k rows — planning 0.133 ms (n=7) and 2.4 ms (n=10k) vs
 *    0.018 / 0.95 ms for the array form, same plan and same execution time — and
 *    the placeholder form hard-FAILS past ~4.5k parameters on the wire protocol
 *    ("bind message has 4464 parameter formats but 0 parameters") where one array
 *    param takes 70k without complaint. Note the array must go through
 *    `sql.param()`: a bare `${arr}` in a `sql` template is expanded into n
 *    placeholders, compiling to the invalid `ANY(($1,$2)::text[])`.
 */
export async function takenHandles(handles: string[]): Promise<Set<string>> {
  // ponytail: no cap on `handles`. Today's only caller passes ≤7 and one array
  // param has no protocol ceiling; chunk it if a bulk caller ever appears (planning
  // cost grows with n — measured 0.95 ms at 10k).
  if (handles.length === 0) return new Set();
  const lowered = handles.map((h) => h.toLowerCase());
  const rows = await db
    .select({ handle: sql<string | null>`lower(${user.handle})` })
    .from(user)
    .where(sql`lower(${user.handle}) = ANY(${sql.param(lowered)}::text[])`);
  // `sql<T>` is an ASSERTION, not a check (fragility rule 10 — an `any`/cast that
  // leaks in from an untyped boundary is still unchecked). Typing it as nullable
  // and narrowing here means the day someone loosens the WHERE, a NULL becomes a
  // dropped row rather than a `Set<string>` that secretly holds null.
  return new Set(rows.flatMap((r) => (typeof r.handle === "string" ? [r.handle] : [])));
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
    // The handle is part of every published character's search haystack
    // (`@handle` matches), so the rows this user published BEFORE picking one
    // are rewritten here, at the one place the handle is set.
    await refreshSearchTextForUser(userId);
    return { ok: true, handle: row.handle };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, reason: "taken" };
    throw err;
  }
}
