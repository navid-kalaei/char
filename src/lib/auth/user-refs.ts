// The `user.short_id` ↔ uuid seam.
//
// Lives HERE and not in `current-user.ts` for two reasons. It is a different
// concern — that module is about the SESSION (who is calling), this one is
// about addressing an account someone else named — and, load-bearingly,
// `current-user.ts` imports `next/headers`, which the plain-node script loader
// (`scripts/ts-register.mjs`) cannot resolve. Modules the suites import
// directly, like `lib/community/moderation-queue.ts`, need these resolvers
// without dragging the Next request context in with them.

import { eq, inArray } from "drizzle-orm";
// Relative-safe alias (see personas.ts): also loaded by scripts/ts-register.mjs.
import { db } from "@/db/index";
import { user as userTable } from "@/db/schema/auth";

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
