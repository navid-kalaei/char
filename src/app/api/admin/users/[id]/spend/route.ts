import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { resolveUserRef } from "@/lib/auth/user-refs";
import { getSpendSummary, spendSummaryToWire } from "@/lib/billing/spend-summary";
import { SpendWindowSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Admin twin of GET /api/billing/spend: the SAME user-safe rollup (spend/added
 * series + spend-by-category — never COGS/margin) for the account named by the
 * `[id]` path ref, so an admin investigating a wallet sees exactly what the
 * user sees. Response IS SpendSummaryResponseSchema via spendSummaryToWire.
 */
export const GET = withAdmin(async (req, ctx: Ctx, _userId) => {
  const userId = await resolveUserRef(decodeURIComponent((await ctx.params).id));
  if (!userId) return NextResponse.json({ error: "User not found." }, { status: 404 });
  const parsed = SpendWindowSchema.safeParse(
    new URL(req.url).searchParams.get("days") ?? undefined
  );
  if (!parsed.success) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  return NextResponse.json(spendSummaryToWire(await getSpendSummary(userId, parsed.data)));
});
