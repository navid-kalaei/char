// POST /api/characters/ideas/[ideaRef]/cast/[memberRef]/avatar — "make this
// the avatar" from the sheet's candidate rail. Body: { imageId }.
//
// The member-scoped door onto the §10.3 byte-copy (`applyImageAsAvatar`): the
// image's bytes are copied into the avatar store and a new card snapshot is
// written. Both the member and the image are re-resolved under the session
// user — a foreign id on either side is the same 404.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { resolveCastMember } from "@/lib/characters/creator-store";
import { applyImageAsAvatar } from "@/lib/images/library";
import { CharacterEditConflict } from "@/lib/characters/characters";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ideaRef: string; memberRef: string }>;
}

const bodySchema = z.object({ imageId: z.string().min(1).max(200) });

export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const { ideaRef, memberRef } = await params;
  const parsed = await readJsonBody(req, bodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const member = await resolveCastMember(
    userId,
    decodeURIComponent(ideaRef),
    decodeURIComponent(memberRef),
  );
  if (!member) return NextResponse.json({ error: "Cast member not found." }, { status: 404 });

  let result;
  try {
    result = await applyImageAsAvatar(userId, parsed.data.imageId, {
      kind: "character",
      characterLineageId: member.lineageId,
    });
  } catch (err) {
    // Applying an avatar writes a new card snapshot, so it races edits in
    // another tab exactly like a save does — surface the same 409 the editor
    // already knows how to explain instead of a 500.
    if (err instanceof CharacterEditConflict) {
      return NextResponse.json(
        { error: "This character changed in another tab — reload and try again.", code: "conflict" },
        { status: 409 },
      );
    }
    throw err;
  }

  if (!result.ok) {
    const status = result.code === "not_found" ? 404 : result.code === "conflict" ? 409 : 410;
    return NextResponse.json({ error: result.message, code: result.code }, { status });
  }
  return NextResponse.json(result);
});
