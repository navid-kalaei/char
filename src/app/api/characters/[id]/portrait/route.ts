// POST /api/characters/[id]/portrait — the one-click card portrait (the §10.2
// gate's way through): prompt from the card, render on the default model,
// screen, set as the portrait — all server-side, no body. See
// `lib/images/card-portrait.ts` for the why.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { createCardPortrait } from "@/lib/images/card-portrait";
import { GENERATE_ERROR_STATUS } from "@/lib/images/generate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The wand run + a synchronous render, well inside the provider budget.
export const maxDuration = 120;

interface Ctx {
  params: Promise<{ id: string }>;
}

export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const ref = decodeURIComponent((await params).id);
  // Owner-scoped: a foreign or unknown ref is the same 404.
  const lineage = await resolveLineageRef(userId, ref);
  if (!lineage) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const result = await createCardPortrait(userId, lineage.id);
  if (result.ok) {
    return NextResponse.json({
      kind: "character",
      image: result.image,
      avatarUrl: result.avatarUrl,
      cardId: result.cardId,
      version: result.version,
      changed: result.changed,
    });
  }
  const status =
    result.code === "not_found" ? 404 : result.code === "conflict" ? 409 : GENERATE_ERROR_STATUS[result.code];
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
      ...(result.retryAfterSec != null ? { retryAfterSec: result.retryAfterSec } : {}),
      ...(result.requiredMicro != null ? { requiredMicro: result.requiredMicro } : {}),
      ...(result.availableMicro != null ? { availableMicro: result.availableMicro } : {}),
    },
    {
      status,
      ...(result.retryAfterSec != null ? { headers: { "Retry-After": String(result.retryAfterSec) } } : {}),
    },
  );
});
