import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { resolveUserRef, userRefsById } from "@/lib/auth/user-refs";
import { queryUsage, parseUsageParams } from "@/lib/billing/usage-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A user id no row can hold — the "filter matched nothing" sentinel, so an
 *  unknown `?user=` reads as an empty log rather than the whole platform's.
 *  A plain literal, not a NUL: Postgres rejects NUL bytes in text parameters,
 *  which would be a 500 instead of the empty result this is for. */
const NO_SUCH_USER = "no-such-user";

/**
 * Cross-user usage log — admin only (withAdmin, mirroring
 * /api/admin/users). Unlike the user route, this does NOT force a userId; it
 * accepts an optional `user` filter so an admin can scope to one account.
 */
export const GET = withAdmin(async (req, _ctx, _userId) => {
  const url = new URL(req.url);
  const params = parseUsageParams(url);
  // `?user=` carries the account's ADMIN ref (§10 A2), which the log's uuid
  // column needs resolved. An unknown ref must NOT fall through to an unscoped
  // cross-user read, so it resolves to a filter that matches nothing.
  const ref = url.searchParams.get("user")?.trim();
  const userId = ref ? ((await resolveUserRef(ref)) ?? NO_SUCH_USER) : undefined;
  // Admins see the full log, platform-paid internal rows included.
  const result = await queryUsage({ ...params, userId, includeInternal: true });
  // §10 A2 at the wire, like the billing stats/risk/integrity routes: the log
  // keys on the uuid; the client's email map (and `?user=`) speak
  // user.short_id. Unmapped, every row printed its raw uuid (VT-077).
  const refs = await userRefsById(result.rows.map((r) => r.userId));
  return NextResponse.json({
    ...result,
    rows: result.rows.map((r) => ({ ...r, userId: refs.get(r.userId) ?? r.userId })),
  });
});
