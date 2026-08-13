// PATCH /api/creator/builds/[ref]/look — edit the portrait look line. Editable
// while the first render is queued and any time after; edits apply to the NEXT
// batch (wireframe §04 — the in-flight batch keeps the line it started with).

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { updateBuildLook } from "@/lib/characters/creator-build";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ref: string }>;
}

/** Same ceiling as the description stage's `look` output — one shared bound
 *  would be nice, but the stage schema's field carries min(1) the edit box
 *  must not (clearing while queued is legitimate); the 300 is the DB-safety
 *  ceiling both agree on (creator-schema.ts). */
const bodySchema = z.object({ look: z.string().trim().max(300) });

export const PATCH = withUser(async (req, { params }: Ctx, userId) => {
  const ref = decodeURIComponent((await params).ref);
  const parsed = await readJsonBody(req, bodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const resolved = await resolveLineageRef(userId, ref);
  if (!resolved) return NextResponse.json({ error: "Build not found." }, { status: 404 });
  const ok = await updateBuildLook(userId, resolved.id, parsed.data.look);
  if (!ok) return NextResponse.json({ error: "Build not found." }, { status: 404 });
  return NextResponse.json({ ok: true });
});
