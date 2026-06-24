import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { getBalance, getLedger, getLedgerStats, adjust } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PostSchema = z.object({
  userId: z.string().optional(),
  amountUsd: z.number().optional(),
  note: z.string().optional(),
});

/**
 * Admin billing: inspect any user's balance + ledger and comp/correct credit.
 * Admin-gated (withAdmin). The TARGET user id comes from the request here
 * (an admin acting ON another account) — that's the one deliberate exception to
 * "userId only from session", and it's allowed solely because the caller is a
 * verified admin. The admin's own identity is never the target.
 */

// GET ?userId=… — that user's balance + recent ledger.
export const GET = withAdmin(async (req, _ctx, _userId) => {
  const userId = new URL(req.url).searchParams.get("userId");
  if (!userId) {
    return NextResponse.json({ error: "userId required" }, { status: 400 });
  }
  const url = new URL(req.url);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 100)));
  const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0));
  const [balance, ledger, stats] = await Promise.all([
    getBalance(userId),
    getLedger(userId, { limit, offset }),
    getLedgerStats(userId),
  ]);
  return NextResponse.json({
    balanceUsd: balance.balanceMicro / MICRO_PER_USD,
    availableUsd: balance.availableMicro / MICRO_PER_USD,
    stats: {
      addedUsd: stats.addedMicro / MICRO_PER_USD,
      spentUsd: stats.spentMicro / MICRO_PER_USD,
      clawedBackUsd: stats.clawedBackMicro / MICRO_PER_USD,
      count: stats.count,
      lastAt: stats.lastAt,
    },
    entries: ledger.map((e) => ({
      id: e.id,
      kind: e.kind,
      amountUsd: e.amountMicro / MICRO_PER_USD,
      balanceAfterUsd: e.balanceAfterMicro / MICRO_PER_USD,
      source: e.source,
      createdAt: e.createdAt,
      meta: e.meta,
    })),
  });
});

// POST { userId, amountUsd, note } — signed adjustment (grant or correction).
export const POST = withAdmin(async (req, _ctx, _userId) => {
  const parsed = await readJsonBody(req, PostSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;
  const { userId } = body;
  const amountUsd = Number(body.amountUsd);
  if (!userId || !Number.isFinite(amountUsd) || amountUsd === 0) {
    return NextResponse.json(
      { error: "Expected { userId, amountUsd (non-zero), note? }" },
      { status: 400 }
    );
  }
  const amountMicro = Math.round(amountUsd * MICRO_PER_USD);
  const res = await adjust({
    userId,
    amountMicro,
    kind: "adjustment",
    source: "admin",
    refId: randomUUID(), // each admin action is a distinct ledger entry
    meta: { note: body.note ?? null, kind: "admin_adjustment" },
  });
  return NextResponse.json({
    ok: res.applied,
    balanceUsd: res.balanceMicro / MICRO_PER_USD,
  });
});
