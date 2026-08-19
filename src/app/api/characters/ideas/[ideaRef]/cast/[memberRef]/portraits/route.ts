// GET /api/characters/ideas/[ideaRef]/cast/[memberRef]/portraits — the sheet's
// candidate rail: every generated image rooted in this member's storage, in
// the same GeneratedImageView shape the studio and library use. Member-scoped
// so the creator wire never carries the internal lineage id (the render itself
// stays lineage-keyed — §10.2 — and the server does the mapping).

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { resolveCastMember } from "@/lib/characters/creator-store";
import { listUserImages } from "@/lib/images/library";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ideaRef: string; memberRef: string }>;
}

export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const { ideaRef, memberRef } = await params;
  const member = await resolveCastMember(
    userId,
    decodeURIComponent(ideaRef),
    decodeURIComponent(memberRef),
  );
  if (!member) return NextResponse.json({ error: "Cast member not found." }, { status: 404 });
  const images = await listUserImages(userId, {
    kind: "character",
    characterLineageId: member.lineageId,
  });
  return NextResponse.json({ images });
});
