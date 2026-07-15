import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { markClawbackReviewed } from "@/lib/billing/wallet";
import {
  getNegativeWallets,
  getClawbackEvents,
  getRiskCounts,
} from "@/lib/billing/wallet-analytics";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PostSchema = z.object({
  source: z.string().optional(),
  refId: z.string().optional(),
  note: z.string().optional(),
});

/**
 * Admin risk surface: negative-balance wallets (debt from chargebacks/refunds on
 * already-spent credit) and a refund/chargeback triage queue. Admin-gated. The
 * target user ids come from the DB, not the request. GET reads; POST marks a
 * clawback reviewed (the only write — to the separate clawback_review log, never
 * the immutable ledger).
 */
export const GET = withAdmin(async (_req, _ctx, _userId) => {
  const [counts, negativeWallets, clawbacks] = await Promise.all([
    getRiskCounts(),
    getNegativeWallets(100),
    getClawbackEvents({ limit: 200 }),
  ]);

  return NextResponse.json({
    counts: {
      negativeWalletCount: counts.negativeWalletCount,
      outstandingDebtUsd: counts.outstandingDebtMicro / MICRO_PER_USD,
      chargebacks30dUsd: counts.chargebacks30dMicro / MICRO_PER_USD,
      refunds30dUsd: counts.refunds30dMicro / MICRO_PER_USD,
      chargebacks30dCount: counts.chargebacks30dCount,
      refunds30dCount: counts.refunds30dCount,
      unreviewedClawbacks: counts.unreviewedClawbacks,
    },
    negativeWallets: negativeWallets.map((w) => ({
      userId: w.userId,
      balanceUsd: w.balanceMicro / MICRO_PER_USD,
      chargebackCount: w.chargebackCount,
      refundCount: w.refundCount,
      lastClawbackAt: w.lastClawbackAt,
    })),
    clawbacks: clawbacks.map((c) => ({
      id: c.id,
      userId: c.userId,
      kind: c.kind,
      amountUsd: c.amountMicro / MICRO_PER_USD,
      source: c.source,
      refId: c.refId,
      meta: c.meta,
      createdAt: c.createdAt,
      reviewed: c.reviewed,
      reviewedBy: c.reviewedBy,
      reviewedAt: c.reviewedAt,
      reviewNote: c.reviewNote,
    })),
  });
});

// POST { source, refId, note? } — mark a clawback reviewed (reviewer = admin session).
export const POST = withAdmin(async (req, _ctx, reviewedBy) => {
  const parsed = await readJsonBody(req, PostSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;
  const { source, refId } = body;
  if (!source || !refId) {
    return NextResponse.json({ error: "Expected { source, refId, note? }" }, { status: 400 });
  }
  const res = await markClawbackReviewed({ source, refId, reviewedBy, note: body.note ?? null });
  return NextResponse.json(res);
});
