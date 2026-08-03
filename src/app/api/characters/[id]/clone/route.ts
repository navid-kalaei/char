import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { getLineage } from "@/lib/characters/character-store";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { clonePublicCharacter } from "@/lib/characters/public-library";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * "Make a copy to edit": fork a PUBLIC character ([id] = the public lineageId)
 * into the caller's own library as a new, independent lineage over the shared
 * snapshot. The public original is untouched. Returns the new lineageId so the
 * client can open its (private) edit form. Idempotent for an un-edited copy.
 */
export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const publicLineageId = decodeURIComponent((await params).id);
  try {
    const lineageId = await clonePublicCharacter(userId, publicLineageId);
    if (!lineageId) {
      return NextResponse.json({ error: "That character isn't available to copy." }, { status: 404 });
    }
    // `shortId` is the clone's humane URL ref — what the client navigates to.
    const shortId = (await getLineage(userId, lineageId))?.shortId ?? null;
    return NextResponse.json({ lineageId, characterId: lineageId, shortId });
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to make a copy. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
