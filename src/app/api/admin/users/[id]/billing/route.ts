import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { resolveUserRef } from "@/lib/auth/user-refs";
import { readJsonBody } from "@/lib/validation";
import { getBalance, getLedger, getLedgerStats, adjust } from "@/lib/billing/wallet";
import { ledgerEntryToWire, receiptUrlsFor } from "@/lib/billing/spend-summary";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { endPassIfOverdrawn } from "@/lib/privacy/pass";
import { reverseUnlocksIfOverdrawn } from "@/lib/community/character-unlocks";
import type { AdminAdjustResponse, AdminUserBillingResponse } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GetParamsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

const PostSchema = z.object({
  // The target is the `[id]` path segment now — a body `userId` beside it would
  // be a second spelling of the same identity (§10 A1).
  // A signed grant/correction — finite and non-zero (a zero adjustment is a no-op).
  amountUsd: z.number().finite().refine((n) => n !== 0, "must be non-zero"),
  note: z.string().max(500).optional(),
});

/**
 * Admin billing: inspect any user's balance + ledger and comp/correct credit.
 * Admin-gated (withAdmin). The TARGET account is the `[id]` path segment — its
 * `user.short_id` ref (§10 A1: required identity is a path segment, not the
 * `?userId=` query this used to take; §10 A2: the ref, not the uuid). That the
 * target comes from the request at all is the one deliberate exception to
 * "userId only from session", allowed solely because the caller is a verified
 * admin. The admin's own identity is never the target.
 */

type Ctx = { params: Promise<{ id: string }> };

// GET — that user's balance + recent ledger.
export const GET = withAdmin(async (req, ctx: Ctx, _userId) => {
  const userId = await resolveUserRef(decodeURIComponent((await ctx.params).id));
  if (!userId) {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }
  const p = new URL(req.url).searchParams;
  const parsed = GetParamsSchema.safeParse({
    limit: p.get("limit") ?? undefined,
    offset: p.get("offset") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const [balance, ledger, stats] = await Promise.all([
    getBalance(userId),
    getLedger(userId, parsed.data),
    getLedgerStats(userId),
  ]);
  // Same receipt join the user payments page gets (spend-summary.ts) — the
  // admin ledger must never resolve receipts differently.
  const receipts = await receiptUrlsFor(userId, ledger);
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
      ...ledgerEntryToWire(e),
      receiptUrl: receipts.get(e.id) ?? null,
    })),
  } satisfies AdminUserBillingResponse);
});

// POST { amountUsd, note } — signed adjustment (grant or correction).
export const POST = withAdmin(async (req, ctx: Ctx, _userId) => {
  const userId = await resolveUserRef(decodeURIComponent((await ctx.params).id));
  if (!userId) return NextResponse.json({ error: "User not found." }, { status: 404 });
  const parsed = await readJsonBody(req, PostSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { amountUsd, note } = parsed.data;
  const amountMicro = Math.round(amountUsd * MICRO_PER_USD);
  const res = await adjust({
    userId,
    amountMicro,
    kind: "adjustment",
    source: "admin",
    refId: randomUUID(), // each admin action is a distinct ledger entry
    meta: { note: note ?? null, kind: "admin_adjustment" },
  });
  // A negative correction can take back the paid money a Privacy Pass rode on.
  // Unlocks first: reversing one returns its price, which may be all it takes
  // to keep the pass.
  if (amountMicro < 0 && res.applied) {
    await reverseUnlocksIfOverdrawn(userId, "admin");
    await endPassIfOverdrawn(userId);
  }
  return NextResponse.json({
    ok: res.applied,
    balanceUsd: res.balanceMicro / MICRO_PER_USD,
  } satisfies AdminAdjustResponse);
});
