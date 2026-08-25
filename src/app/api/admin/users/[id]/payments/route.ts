import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { resolveUserRef } from "@/lib/auth/user-refs";
import { getPaymentsHistory, paymentsHistoryToWire } from "@/lib/billing/spend-summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ParamsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

type Ctx = { params: Promise<{ id: string }> };

/**
 * Admin twin of GET /api/billing/payments: that account's money-in record
 * (non-debit ledger rows with receipt links + the unfinished-attempts strip),
 * by the `[id]` path ref. Response IS PaymentsResponseSchema via
 * paymentsHistoryToWire.
 */
export const GET = withAdmin(async (req, ctx: Ctx, _userId) => {
  const userId = await resolveUserRef(decodeURIComponent((await ctx.params).id));
  if (!userId) return NextResponse.json({ error: "User not found." }, { status: 404 });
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
