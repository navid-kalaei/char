// POST /api/ideas/[ideaRef]/deal — deal one hand of suggestions.
//
// A thin mapper over `enqueueDeal`: the cap, the balance gate and the
// one-live-deal-per-idea rule all live in the dealer, so a direct API call is
// enforced identically to the UI. A foreign ref is the SAME 404 as an absent one
// (the resolver is userId-scoped), so this can't leak that someone else's idea
// exists.
//
// 202, not 200: the batch is accepted, not finished. The client watches it land
// by polling GET /api/ideas/[ideaRef] while `idea.dealing` is true — the
// app's one live-update pattern for background work (use-studio-thread.ts).

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { resolveIdeaRef, readDealEstimate } from "@/lib/characters/creator-store";
import { enqueueDeal, runDueCreatorDeals, type EnqueueDealResult } from "@/lib/characters/creator-deal";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ideaRef: string }>;
}

/** The shape three of the four money endpoints already use (images, tasks,
 *  studio) — and the one their clients already read. */
const STATUS: Record<Extract<EnqueueDealResult, { ok: false }>["code"], number> = {
  not_found: 404,
  already_dealing: 409,
  insufficient_balance: 402,
  rate_limited: 429,
  unavailable: 503,
};

/** Optional per-press hand size. The body may be ABSENT entirely (Spark's shelf
 *  and the Cast grid deal body-less at the settings cap), so an empty/missing
 *  body parses as {} rather than 400ing. The dealer clamps `count` to the
 *  settings cap server-side — this can narrow a hand, never widen one. */
const dealBodySchema = z.object({
  count: z.number().int().min(1).max(8).optional(),
  /** "Create directly" (the cast page): build every card the moment the hand
   *  lands. Explicit per press — never read from the remembered setting, so a
   *  paid build can only start from a press that asked for one. */
  autoBuild: z.boolean().optional(),
});

export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const ref = decodeURIComponent((await params).ideaRef);
  const resolved = await resolveIdeaRef(userId, ref);
  if (!resolved) return NextResponse.json({ error: "Idea not found." }, { status: 404 });

  const raw: unknown = await req.json().catch(() => ({}));
  const body = dealBodySchema.safeParse(raw);
  if (!body.success) {
    const error = body.error.issues
      .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
      .join("; ");
    return NextResponse.json({ error }, { status: 400 });
  }

  const result = await enqueueDeal(userId, resolved.id, body.data.count, {
    autoBuild: body.data.autoBuild,
  });
  if (!result.ok) {
    const headers = result.retryAfterSec ? { "Retry-After": String(result.retryAfterSec) } : undefined;
    return NextResponse.json(
      {
        error: result.message,
        code: result.code,
        ...(result.availableMicro != null ? { availableMicro: result.availableMicro } : {}),
        ...(result.requiredMicro != null ? { requiredMicro: result.requiredMicro } : {}),
        // In the body too, as everywhere else: fetch gives the client no
        // portable read of the Retry-After header.
        ...(result.retryAfterSec != null ? { retryAfterSec: result.retryAfterSec } : {}),
      },
      { status: STATUS[result.code], headers },
    );
  }

  // Start dealing NOW rather than on the next worker tick. Detached on purpose:
  // the batch outlives this request (and the tab), and the background loop is
  // the restart-durability backstop, not the normal path. Safe to double-fire —
  // the lease is FOR UPDATE SKIP LOCKED, so the loop can never run the same row.
  void runDueCreatorDeals().catch((err) => reportError("creator.deal/kick", err, { userId }));

  return NextResponse.json(
    { deal: { id: result.dealId, cap: result.cap }, estimate: await readDealEstimate(userId) },
    { status: 202 },
  );
});
