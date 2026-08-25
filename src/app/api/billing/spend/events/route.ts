import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { getSpendEvents, ledgerEntryToWire } from "@/lib/billing/spend-summary";
import { SPEND_CATEGORIES } from "@/lib/billing/spend-categories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ParamsSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  category: z.enum(SPEND_CATEGORIES),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Drill-down under the day×category grid: the debit rows behind one cell.
 *  Session-scoped; same wire shape as the ledger route's entries. */
export const GET = withUser(async (req, _ctx, userId) => {
  const p = new URL(req.url).searchParams;
  const parsed = ParamsSchema.safeParse({
    day: p.get("day"),
    category: p.get("category"),
    limit: p.get("limit") ?? undefined,
    offset: p.get("offset") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const { entries, total } = await getSpendEvents(userId, parsed.data);
  return NextResponse.json({
    entries: entries.map(ledgerEntryToWire),
    total,
  });
});
