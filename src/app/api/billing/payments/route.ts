import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { getPaymentsHistory, paymentsHistoryToWire } from "@/lib/billing/spend-summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ParamsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Money-in history: every non-debit ledger row (top-ups, promo credits,
 *  refunds, chargebacks, adjustments) plus a strip of recent unfinished/failed
 *  top-up attempts. Session-scoped. */
export const GET = withUser(async (req, _ctx, userId) => {
  const p = new URL(req.url).searchParams;
  const parsed = ParamsSchema.safeParse({
    limit: p.get("limit") ?? undefined,
    offset: p.get("offset") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  return NextResponse.json(paymentsHistoryToWire(await getPaymentsHistory(userId, parsed.data)));
});
