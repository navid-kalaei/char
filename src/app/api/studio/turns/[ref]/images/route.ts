// POST /api/studio/turns/[ref]/images — generate ONE image for a ready
// studio turn. `[ref]` is the turn's humane short id (§10 A2). The client sends
// NOTHING but that ref: prompt, model and
// orientation are read from the persisted row (the product hides raw prompts),
// and generateImage() enforces every money/moderation gate exactly as the
// classic endpoint does. Error mapping mirrors POST /api/images.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { generateStudioTurnImage, type TurnImageResult } from "@/lib/studio/turns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Same duration ceiling as /api/images/generate (§3.3): 90s provider wall
// clock + settle overhead.
export const maxDuration = 120;

type Ctx = { params: Promise<{ ref: string }> };

type Code = Extract<TurnImageResult, { ok: false }>["code"];
const STATUS: Record<Code, number> = {
  turn_not_found: 404,
  turn_not_ready: 409,
  feature_disabled: 403,
  subject_not_found: 404,
  model_unavailable: 503,
  rate_limited: 429,
  busy: 503,
  insufficient_balance: 402,
  generation_failed: 502,
  screen_refused: 422,
  pending: 202,
};

export const POST = withUser(async (_req, ctx: Ctx, userId) => {
  const { ref } = await ctx.params;
  const result = await generateStudioTurnImage(userId, ref, { durable: true });
  if (!result.ok && result.code === "pending" && "taskRef" in result && result.taskRef) {
    // The sweeper appends the image to the turn on delivery; the client's
    // turn poll (turnWireById) picks it up like any other image.
    return NextResponse.json({ pending: true, taskId: result.taskRef }, { status: STATUS.pending });
  }
  if (result.ok) {
    return NextResponse.json({ image: result.image, imageCount: result.imageCount });
  }
  const retryAfterSec = "retryAfterSec" in result ? result.retryAfterSec : undefined;
  const headers = retryAfterSec ? { "Retry-After": String(retryAfterSec) } : undefined;
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
      ...(retryAfterSec != null ? { retryAfterSec } : {}),
    },
    { status: STATUS[result.code], headers },
  );
});
