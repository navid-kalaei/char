import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { queryUsage, parseUsageParams } from "@/lib/billing/usage-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A user's own usage log. The query is ALWAYS scoped to the session userId —
 * never a value from the request — so one user can never read another's rows.
 * Filters/pagination come from the query string (see parseUsageParams).
 */
export const GET = withUser(async (req, _ctx, userId) => {
  const params = parseUsageParams(new URL(req.url));
  // The session userId is forced here and cannot be overridden by the caller.
  const result = await queryUsage({ ...params, userId });
  return NextResponse.json(result);
});
