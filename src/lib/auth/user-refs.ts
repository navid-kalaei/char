// The `user.short_id` ↔ uuid seam.
//
// Lives HERE and not in `current-user.ts` for two reasons. It is a different
// concern — that module is about the SESSION (who is calling), this one is
// about addressing an account someone else named — and, load-bearingly,
// `current-user.ts` imports `next/headers`, which the plain-node script loader
// (`scripts/ts-register.mjs`) cannot resolve. Modules the suites import
// directly, like `lib/community/moderation-queue.ts`, need these resolvers
// without dragging the Next request context in with them.

import { asc, eq, inArray, sql } from "drizzle-orm";
// Relative-safe alias (see personas.ts): also loaded by scripts/ts-register.mjs.
import { db } from "@/db/index";
import { user as userTable } from "@/db/schema/auth";
import { escapeLike, normalizeQuery } from "@/lib/search-terms";
import type { AdminUserOption } from "@/lib/validators";

/**
 * Resolve an ADMIN-surface user ref — `user.short_id`, the only form
 * `/admin/users/[id]` and `/api/admin/users/[id]/…` accept (§10 A2) — to the
 * internal uuid. Deliberately NOT scoped: an admin reads any account, and the
 * `withAdmin`/`requireAdmin` wrapper is what gates who may ask. Unknown ref →
 * null, which every caller turns into the same 404.
 */
export async function resolveUserRef(ref: string): Promise<string | null> {
  const rows = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(eq(userTable.shortId, ref))
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * The inverse, for the handful of server-side producers that hold a uuid and
 * need to BUILD an admin link (payment anomalies, the wallet-drift tick). Any
 * failure is null so an alert can degrade to a link without a preselect rather
 * than throwing inside the money path.
 */
export async function userRefFor(userId: string): Promise<string | null> {
  try {
    const rows = await db
      .select({ shortId: userTable.shortId })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1);
    return rows[0]?.shortId ?? null;
  } catch {
    return null;
  }
}

/** The batch form of `userRefFor`, for admin lists. Ids with no row are simply
 *  absent from the map — a caller that can't build an admin URL for a row must
 *  decide what to do rather than emit one that 404s. */
export async function userRefsById(userIds: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(userIds)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: userTable.id, shortId: userTable.shortId })
    .from(userTable)
    .where(inArray(userTable.id, unique));
  return new Map(rows.map((r) => [r.id, r.shortId]));
}

/** What an admin panel shows for an account it found by uuid: the ref it
 *  addresses it by, plus the email/ban state it renders. The billing routes
 *  carry these on their own rows, so no panel needs the whole user table to
 *  label the handful of accounts it lists. Missing ids are absent, as above. */
export interface UserLabel {
  ref: string;
  email: string;
  banned: boolean;
}

export async function userLabelsById(userIds: string[]): Promise<Map<string, UserLabel>> {
  const unique = [...new Set(userIds)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: userTable.id, ref: userTable.shortId, email: userTable.email, banned: userTable.banned })
    .from(userTable)
    .where(inArray(userTable.id, unique));
  return new Map(rows.map((r) => [r.id, { ref: r.ref, email: r.email, banned: Boolean(r.banned) }]));
}

/** The picker's page size, and the ceiling the route enforces. */
export const ADMIN_USER_SEARCH_MAX = 20;

/**
 * The haystack the admin user search matches, ONE expression shared with the
 * trigram index `user_admin_search_trgm` (migration 0100) — the planner only
 * uses that index when the query spells the indexed expression exactly.
 */
const ADMIN_SEARCH_HAYSTACK = sql`(${userTable.email} || ' ' || coalesce(${userTable.name}, '') || ' ' || ${userTable.shortId})`;

/**
 * Search EVERY account (never a prefetched subset) by email, name or ref.
 * The whole query is one escaped substring (`%` and `_` are literal). An empty
 * query matches nothing — the picker asks for a search rather than listing
 * "some" accounts. Ordered by email then uuid so equal rows never reshuffle.
 */
export async function searchUsersForAdmin(rawQuery: string, limit: number): Promise<AdminUserOption[]> {
  const q = normalizeQuery(rawQuery);
  if (!q) return [];
  const rows = await db
    .select({ id: userTable.shortId, email: userTable.email, name: userTable.name, banned: userTable.banned })
    .from(userTable)
    .where(sql`${ADMIN_SEARCH_HAYSTACK} ILIKE ${`%${escapeLike(q)}%`}`)
    .orderBy(asc(userTable.email), asc(userTable.id))
    .limit(Math.min(limit, ADMIN_USER_SEARCH_MAX));
  return rows.map((r) => ({ ...r, banned: Boolean(r.banned) }));
}

/** The one account a `?user=<ref>` deep link names, for the picker's SSR label.
 *  One indexed lookup on `user_short_id_uq`; unknown ref → null. */
export async function adminUserOptionByRef(ref: string): Promise<AdminUserOption | null> {
  const rows = await db
    .select({ id: userTable.shortId, email: userTable.email, name: userTable.name, banned: userTable.banned })
    .from(userTable)
    .where(eq(userTable.shortId, ref))
    .limit(1);
  const r = rows[0];
  return r ? { ...r, banned: Boolean(r.banned) } : null;
}
