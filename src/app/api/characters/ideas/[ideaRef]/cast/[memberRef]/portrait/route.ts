// POST /api/characters/ideas/[ideaRef]/cast/[memberRef]/portrait — the
// "↻ 2 more" tap: queue one batch of exactly PORTRAIT_BATCH_SIZE candidate
// renders (wireframe §04).
//
// One batch in flight per member (the partial unique index — a second tap is a
// clean 409, the double-tap spend guard), price disclosed on the button BEFORE
// the tap (the estimate rides every member-detail read). Renders are ordinary
// user-paid generations: each settles itself, a failed one is refunded by
// construction. 202-and-poll like every queued creator surface.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { resolveCastMember } from "@/lib/characters/creator-store";
import {
  enqueuePortraitBatch,
  runDuePortraitBatches,
  type EnqueueBatchResult,
} from "@/lib/characters/creator-build";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ideaRef: string; memberRef: string }>;
}

const STATUS: Record<Extract<EnqueueBatchResult, { ok: false }>["code"], number> = {
  not_found: 404,
  portrait_not_ready: 409,
  batch_in_flight: 409,
  model_unavailable: 503,
  insufficient_balance: 402,
};

export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const { ideaRef, memberRef } = await params;
  const member = await resolveCastMember(
    userId,
    decodeURIComponent(ideaRef),
    decodeURIComponent(memberRef),
  );
  if (!member) return NextResponse.json({ error: "Cast member not found." }, { status: 404 });

  const result = await enqueuePortraitBatch(userId, member.id);
  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.message,
        code: result.code,
        ...(result.availableMicro != null ? { availableMicro: result.availableMicro } : {}),
        ...(result.requiredMicro != null ? { requiredMicro: result.requiredMicro } : {}),
      },
      { status: STATUS[result.code] },
    );
  }

  void runDuePortraitBatches().catch((err) => reportError("creator.batch/kick", err, { userId }));

  return NextResponse.json(
    { batch: { id: result.batchId, priceMicro: result.priceMicro } },
    { status: 202 },
  );
});
