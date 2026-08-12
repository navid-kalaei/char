// POST /api/studio/sessions/[ref]/opener — generate (or return the already-
// generated) first-run lore hook for an empty thread. Best-effort by
// construction: ensureStudioOpener never throws, so this always 200s with
// either the text or null (the client keeps its deterministic fallback on
// null — no error state to render).

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { resolveStudioSession } from "@/lib/studio/sessions";
import { ensureStudioOpener } from "@/lib/studio/opener";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ ref: string }> };

export const POST = withUser(async (_req, ctx: Ctx, userId) => {
  const { ref } = await ctx.params;
  const session = await resolveStudioSession(userId, ref);
  if (!session) return NextResponse.json({ error: "Session not found." }, { status: 404 });
  const opener = await ensureStudioOpener(userId, session);
  return NextResponse.json({ opener });
});
