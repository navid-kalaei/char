// GET /api/characters/ideas/[ideaRef]/cast/[memberRef] — the member sheet's
// poll target: sections + charge state + look line + card content + live
// portrait batch, in one read. Both refs are humane short ids (the only form
// private URLs take), resolved together: a member that doesn't belong to this
// idea is the SAME 404 as an unknown one (the canonical-URL rule — never a
// redirect that would leak where the member really lives).
//
// Polling this IS watching (§05b): the read stamps `watched_at`, which is what
// suppresses the build's ready-notification for the sheet the user has open.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { resolveCastMember } from "@/lib/characters/creator-store";
import { getMemberDetail } from "@/lib/characters/creator-build";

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
  const detail = await getMemberDetail(userId, member.id);
  if (!detail) return NextResponse.json({ error: "Cast member not found." }, { status: 404 });
  return NextResponse.json(detail);
});
