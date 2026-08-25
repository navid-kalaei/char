import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { getLedger, getLedgerCount } from "@/lib/billing/wallet";
import { ledgerEntryToWire } from "@/lib/billing/spend-summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ParamsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** The session user's wallet ledger (credits + debits). Always session-scoped. */
export const GET = withUser(async (req, _ctx, userId) => {
  const url = new URL(req.url);
  const parsed = ParamsSchema.safeParse({
    limit: url.searchParams.get("limit") ?? undefined,
    offset: url.searchParams.get("offset") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const [rows, total] = await Promise.all([
    getLedger(userId, parsed.data),
    getLedgerCount(userId),
  ]);
  return NextResponse.json({
    entries: rows.map(ledgerEntryToWire),
    total,
  });
});
