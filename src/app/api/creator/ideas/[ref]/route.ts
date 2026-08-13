// GET /api/creator/ideas/[ref] — one idea's suggestions + cast, the read behind
// both the Suggestions screen (02) and the Cast grid (05b).
//
// `ref` is the humane short id, the only form this private surface accepts. A
// foreign ref is the SAME 404 as an absent one — the resolver is userId-scoped,
// so the route cannot leak that someone else's idea exists.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { getIdeaDetail, resolveIdeaRef, touchIdea } from "@/lib/characters/creator-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ref: string }>;
}

export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const ref = decodeURIComponent((await params).ref);
  const resolved = await resolveIdeaRef(userId, ref);
  if (!resolved) return NextResponse.json({ error: "Idea not found." }, { status: 404 });

  // Opening the cast IS reopening the idea (wireframe 01: "open cast" is one of
  // the two ways back in), so the shelf reorders the same way as re-typing it.
  await touchIdea(userId, resolved.id);
  const detail = await getIdeaDetail(userId, resolved.id);
  if (!detail) return NextResponse.json({ error: "Idea not found." }, { status: 404 });
  return NextResponse.json(detail);
});
