import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { queryUsage, parseUsageParams } from "@/lib/billing/usage-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cross-user usage log — admin only (withAdmin, mirroring
 * /api/admin/users). Unlike the user route, this does NOT force a userId; it
 * accepts an optional `user` filter so an admin can scope to one account.
 */
export const GET = withAdmin(async (req, _ctx, _userId) => {
  const url = new URL(req.url);
  const params = parseUsageParams(url);
  const userId = url.searchParams.get("user")?.trim() || undefined;
  const result = await queryUsage({ ...params, userId });
  return NextResponse.json(result);
});
