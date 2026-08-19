// POST /api/characters/ideas/[ideaRef]/suggestions/[id]/skip — pass on a suggestion.
//
// A skip is a RELABEL, never a delete: the row survives as the pick-rate signal
// (slice 1's contract), and "not shown again this session" is the read filter in
// `listSuggestions`. The mirror action — pick — has no endpoint by design: it
// happens implicitly when slice 3's build call runs `startBuild`, which marks
// the suggestion `picked` in the same transaction that creates the cast member.
//
// Both ids are userId-scoped in the store, so a foreign suggestion is the same
// 404 as an unknown one and no row is touched.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import {
  getIdeaDetail,
  resolveIdeaRef,
  setSuggestionStatus,
} from "@/lib/characters/creator-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ideaRef: string; id: string }>;
}

export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const { ideaRef, id } = await params;
  const resolved = await resolveIdeaRef(userId, decodeURIComponent(ideaRef));
  if (!resolved) return NextResponse.json({ error: "Idea not found." }, { status: 404 });

  const ok = await setSuggestionStatus(userId, decodeURIComponent(id), "skipped");
  if (!ok) return NextResponse.json({ error: "Suggestion not found." }, { status: 404 });

  // The whole screen re-renders from one payload, so the skipped card leaves the
  // grid without the client having to model the removal itself.
  const detail = await getIdeaDetail(userId, resolved.id);
  if (!detail) return NextResponse.json({ error: "Idea not found." }, { status: 404 });
  return NextResponse.json(detail);
});
