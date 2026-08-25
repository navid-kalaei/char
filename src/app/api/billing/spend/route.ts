import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { getSpendSummary, spendSummaryToWire } from "@/lib/billing/spend-summary";
import { SPEND_WINDOWS, SpendWindowSchema } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Per-user spend rollup: daily spent/added series + spend-by-category, USD at
 *  the edge (µUSD stays server-side). Session-scoped; never carries COGS.
 *  `days` is the closed SPEND_WINDOWS set, not a free integer. */
export const GET = withUser(async (req, _ctx, userId) => {
  const parsed = SpendWindowSchema.safeParse(
    new URL(req.url).searchParams.get("days") ?? undefined
  );
  if (!parsed.success) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  return NextResponse.json(spendSummaryToWire(await getSpendSummary(userId, parsed.data)));
});
