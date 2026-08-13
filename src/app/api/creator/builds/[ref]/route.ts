// GET /api/creator/builds/[ref] — the Build sheet's poll target: sections +
// charge state + look line + card content + live portrait batch, in one read.
// `[ref]` is the character's humane shortId (the only form private URLs take).
//
// Polling this IS watching (§05b): the read stamps `watched_at`, which is what
// suppresses the build's ready-notification for the sheet the user has open.
// A foreign ref is the SAME 404 as an absent one.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { getBuildDetail } from "@/lib/characters/creator-build";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ref: string }>;
}

export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const ref = decodeURIComponent((await params).ref);
  const resolved = await resolveLineageRef(userId, ref);
  if (!resolved) return NextResponse.json({ error: "Build not found." }, { status: 404 });
  const detail = await getBuildDetail(userId, resolved.id);
  if (!detail) return NextResponse.json({ error: "Build not found." }, { status: 404 });
  return NextResponse.json(detail);
});
