import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { userLabelsById } from "@/lib/auth/user-refs";
import { readJsonBody } from "@/lib/validation";
import { markClawbackReviewed } from "@/lib/billing/wallet";
import {
  getNegativeWallets,
  getClawbackEvents,
  getRiskCounts,
  type ClawbackEvent,
} from "@/lib/billing/wallet-analytics";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The GET response — the µUSD→USD projection of the analytics types, named so the
 * admin panel imports it (`import type`) instead of hand-mirroring the shape.
 * The client copy had already drifted (it omitted `reviewedBy`).
 */
export interface RiskResponse {
  counts: {
    negativeWalletCount: number;
    outstandingDebtUsd: number;
    chargebacks30dUsd: number;
    refunds30dUsd: number;
    chargebacks30dCount: number;
    refunds30dCount: number;
    unreviewedClawbacks: number;
  };
  negativeWallets: {
    userId: string;
    /** null when the user row is gone — the panel falls back to the id. */
    email: string | null;
    banned: boolean;
    balanceUsd: number;
    chargebackCount: number;
    refundCount: number;
    lastClawbackAt: string | null;
  }[];
  clawbacks: (Omit<ClawbackEvent, "amountMicro"> & { amountUsd: number; email: string | null })[];
}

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

  // §10 A2 at the wire: wallet-analytics rows carry the Better Auth UUID
  // (ledger/wallet key), but every admin surface speaks `user.short_id` — the
  // ban action (`POST /api/admin/users` → resolveUserRef) and adminUserUrl
  // resolve short refs ONLY. Serializing the uuid made
  // the risk panel's suspend button 404 forever and every email lookup miss.
  // A uuid with no ref row falls back to itself: still displayable, and the
  // panel's actions fail loudly on it instead of silently.
  // Email + ban state ride on the rows, so the panel labels them without
  // loading the user table.
  const labels = await userLabelsById([
    ...negativeWallets.map((w) => w.userId),
    ...clawbacks.map((c) => c.userId),
  ]);
  const refOf = (uuid: string): string => labels.get(uuid)?.ref ?? uuid;
  const emailOf = (uuid: string): string | null => labels.get(uuid)?.email ?? null;

  const payload: RiskResponse = {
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
      userId: refOf(w.userId),
      email: emailOf(w.userId),
      banned: labels.get(w.userId)?.banned ?? false,
      balanceUsd: w.balanceMicro / MICRO_PER_USD,
      chargebackCount: w.chargebackCount,
      refundCount: w.refundCount,
      lastClawbackAt: w.lastClawbackAt,
    })),
    clawbacks: clawbacks.map((c) => ({
      id: c.id,
      userId: refOf(c.userId),
      email: emailOf(c.userId),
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
  };
  return NextResponse.json(payload);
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
