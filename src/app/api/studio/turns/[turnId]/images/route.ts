// POST /api/studio/turns/[turnId]/images — generate ONE image for a ready
// studio turn. The client sends NOTHING but the turn id: prompt, model and
// orientation are read from the persisted row (the product hides raw prompts),
// and generateImage() enforces every money/moderation gate exactly as the
// classic endpoint does. Error mapping mirrors /api/images/generate.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { generateStudioTurnImage, type TurnImageResult } from "@/lib/studio/turns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Same duration ceiling as /api/images/generate (§3.3): 90s provider wall
// clock + settle overhead.
export const maxDuration = 120;

type Ctx = { params: Promise<{ turnId: string }> };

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
};

export const POST = withUser(async (_req, ctx: Ctx, userId) => {
  const { turnId } = await ctx.params;
  const result = await generateStudioTurnImage(userId, turnId);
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
