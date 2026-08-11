// One studio session: thread read (GET), rename (PATCH), delete (DELETE — the
// THREAD only; images always survive by construction). Foreign and unknown
// refs are the same 404. The wire projection never carries imagePrompt/modelId.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  deleteStudioSession,
  getStudioSessionTurns,
  renameStudioSession,
  resolveStudioSession,
  sessionToWire,
} from "@/lib/studio/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ ref: string }> };

export const GET = withUser(async (_req, ctx: Ctx, userId) => {
  const { ref } = await ctx.params;
  const session = await resolveStudioSession(userId, ref);
  if (!session) return NextResponse.json({ error: "Session not found." }, { status: 404 });
  const turns = await getStudioSessionTurns(userId, session);
  return NextResponse.json({ session: sessionToWire(session), turns });
});

const PatchSchema = z.object({
  title: z.string().trim().min(1).max(100),
});

export const PATCH = withUser(async (req, ctx: Ctx, userId) => {
  const { ref } = await ctx.params;
  const session = await resolveStudioSession(userId, ref);
  if (!session) return NextResponse.json({ error: "Session not found." }, { status: 404 });
  const parsed = await readJsonBody(req, PatchSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  await renameStudioSession(userId, session, parsed.data.title);
  return NextResponse.json({ ok: true });
});

export const DELETE = withUser(async (_req, ctx: Ctx, userId) => {
  const { ref } = await ctx.params;
  const session = await resolveStudioSession(userId, ref);
  if (!session) return NextResponse.json({ error: "Session not found." }, { status: 404 });
  await deleteStudioSession(userId, session);
  return NextResponse.json({ ok: true });
});
