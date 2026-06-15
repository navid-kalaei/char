import { NextResponse } from "next/server";
import { requireAdminApi, getSession } from "@/lib/auth/current-user";
import {
  getNegativeWallets,
  getClawbackEvents,
  getRiskCounts,
  markClawbackReviewed,
} from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin risk surface: negative-balance wallets (debt from chargebacks/refunds on
 * already-spent credit) and a refund/chargeback triage queue. Admin-gated. The
 * target user ids come from the DB, not the request. GET reads; POST marks a
 * clawback reviewed (the only write — to the separate clawback_review log, never
 * the immutable ledger).
 */
export async function GET() {
  const denied = await requireAdminApi();
  if (denied) return denied;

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
}

// POST { source, refId, note? } — mark a clawback reviewed (reviewer = admin session).
export async function POST(req: Request) {
  const denied = await requireAdminApi();
  if (denied) return denied;
  const session = await getSession();
  const reviewedBy = session?.user?.id;
  if (!reviewedBy) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { source?: string; refId?: string; note?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const { source, refId } = body;
  if (!source || !refId) {
    return NextResponse.json({ error: "Expected { source, refId, note? }" }, { status: 400 });
  }
  const res = await markClawbackReviewed({ source, refId, reviewedBy, note: body.note ?? null });
  return NextResponse.json(res);
}
