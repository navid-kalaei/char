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
 * "Make a copy to edit": fork a PUBLIC character into the caller's own library as
 * a new, independent lineage over the shared snapshot. The public original is
 * untouched. Idempotent for an un-edited copy.
 *
 * `[id]` is the CATALOG PUBLIC ID — already a short id, since `published_*` PKs
 * and the private short-id aliases share one space (§1). That is why this route
 * now lives under `community` instead of beside the private character routes: as
 * `/api/characters/[id]/clone` it was S9.3, the one sibling in that family taking
 * a different id tier while every neighbour took a lineage ref. The old code even
 * called this "the public lineageId", which is precisely the confusion the move
 * removes — the subject of a clone is the published character, not a lineage.
 */
export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const publicId = decodeURIComponent((await params).id);
  try {
    const lineageId = await clonePublicCharacter(userId, publicId);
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
