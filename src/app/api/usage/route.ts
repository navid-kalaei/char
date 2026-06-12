import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { queryUsage, parseUsageParams } from "@/lib/usage-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A user's own usage log. The query is ALWAYS scoped to the session userId —
 * never a value from the request — so one user can never read another's rows.
 * Filters/pagination come from the query string (see parseUsageParams).
 */
export async function GET(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = parseUsageParams(new URL(req.url));
  // The session userId is forced here and cannot be overridden by the caller.
  const result = await queryUsage({ ...params, userId });
  return NextResponse.json(result);
}
