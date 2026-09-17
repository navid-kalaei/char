// GET /api/ideas/[ideaRef] — one idea's suggestions + cast, the read
// behind the idea page (nominees) and the cast page.
//
// `ideaRef` is the humane short id, the only form this private surface accepts.
// A foreign ref is the SAME 404 as an absent one — the resolver is
// userId-scoped, so the route cannot leak that someone else's idea exists.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { getIdeaDetail, resolveIdeaRef, touchIdea } from "@/lib/characters/creator-store";
import { watchIdeaCast } from "@/lib/characters/creator-build";
import { IDEA_WATCH_PARAM } from "@/lib/api-urls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ideaRef: string }>;
}

export const GET = withUser(async (req, { params }: Ctx, userId) => {
  const ref = decodeURIComponent((await params).ideaRef);
  const resolved = await resolveIdeaRef(userId, ref);
  if (!resolved) return NextResponse.json({ error: "Idea not found." }, { status: 404 });

  // Opening the idea IS reopening it (the shelf reorders the same way as
  // re-typing the sentence).
  await touchIdea(userId, resolved.id);
  // The cast page's read: polling it IS watching every build under the idea
  // (the member-detail route's rule, for the page that shows them all).
  if (new URL(req.url).searchParams.has(IDEA_WATCH_PARAM)) await watchIdeaCast(userId, resolved.id);
  const detail = await getIdeaDetail(userId, resolved.id);
  if (!detail) return NextResponse.json({ error: "Idea not found." }, { status: 404 });
  return NextResponse.json(detail);
});
