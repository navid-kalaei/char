// Studio sessions collection — create (POST) + per-character list (GET).
// Thin HTTP mappers over lib/studio/sessions.ts; identity only from withUser,
// character refs resolved UNDER the user (foreign ≡ absent, both 404).

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { resolveLineageRef } from "@/lib/characters/character-store";
import {
  createStudioSession,
  listStudioSessions,
  sessionToWire,
} from "@/lib/studio/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CreateSchema = z.object({
  /** Character ref — the humane short id of an OWNED lineage (§10 A2: a field
   *  carrying a short ref is named `*Ref`). */
  characterRef: z.string().min(1).max(200),
});

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, CreateSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const lineage = await resolveLineageRef(userId, parsed.data.characterRef);
  if (!lineage) return NextResponse.json({ error: "Character not found." }, { status: 404 });

  const session = await createStudioSession(userId, lineage.id);
  return NextResponse.json({ session: sessionToWire(session) });
});

export const GET = withUser(async (req, _ctx, userId) => {
  const ref = new URL(req.url).searchParams.get("character") ?? "";
  if (!ref) return NextResponse.json({ error: "character is required" }, { status: 400 });

  const lineage = await resolveLineageRef(userId, ref);
  if (!lineage) return NextResponse.json({ error: "Character not found." }, { status: 404 });

  return NextResponse.json(await listStudioSessions(userId, lineage.id));
});
