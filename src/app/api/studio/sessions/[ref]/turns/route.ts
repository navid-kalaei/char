// POST one studio turn: the user's message → assistant reply + hidden prompt
// (lib/studio/turns.ts owns the pipeline). A zero-balance send is persisted as
// a QUEUED turn (202-shaped success with queued:true), never an error — typing
// stays free and the prompt fires when credit lands.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { resolveStudioSession } from "@/lib/studio/sessions";
import { createStudioTurn, type CreateTurnResult } from "@/lib/studio/turns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ ref: string }> };

const BodySchema = z.object({
  text: z.string().trim().min(1).max(4_000),
  /** ↪ Reference: an image id the SENDER owns — the only client-sent reference
   *  datum; ownership is re-verified server-side (foreign/refused ≡ absent). */
  referenceImageId: z.string().uuid().optional(),
});

type TurnErrorCode = Extract<CreateTurnResult, { ok: false }>["code"];
const STATUS: Record<TurnErrorCode, number> = {
  tier_unavailable: 503,
  rate_limited: 429,
  tier_restricted: 403,
  assistant_failed: 502,
  reference_not_found: 404,
};

export const POST = withUser(async (req, ctx: Ctx, userId) => {
  const { ref } = await ctx.params;
  const session = await resolveStudioSession(userId, ref);
  if (!session) return NextResponse.json({ error: "Session not found." }, { status: 404 });

  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const result = await createStudioTurn(
    userId,
    session,
    parsed.data.text,
    parsed.data.referenceImageId,
  );
  if (result.ok) {
    return NextResponse.json({ turn: result.turn, queued: result.queued });
  }
  const headers = result.retryAfterSec ? { "Retry-After": String(result.retryAfterSec) } : undefined;
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
      ...(result.retryAfterSec != null ? { retryAfterSec: result.retryAfterSec } : {}),
    },
    { status: STATUS[result.code], headers },
  );
});
