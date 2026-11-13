import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import type { CharacterCloneResponse } from "@/lib/validators";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { clonePublicCharacter } from "@/lib/characters/public-library";
import { characterLockedResponse } from "@/lib/community/character-unlocks";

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
    const cloned = await clonePublicCharacter(userId, publicId);
    if (!cloned.ok) {
      if (cloned.code === "locked") return characterLockedResponse(publicId, cloned.price);
      return NextResponse.json({ error: "That character isn't available to copy." }, { status: 404 });
    }
    // One id on the wire: the clone's humane ref, which is what the client
    // navigates to and what its follow-up calls address (§10 A2). The clone
    // hands it back, so there is no row to re-read. `satisfies` the shared
    // schema (rule 11) so a reshape here is a compile error in this file, not a
    // runtime parse failure in a client that wasn't updated.
    return NextResponse.json({ ref: cloned.ref } satisfies CharacterCloneResponse);
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to make a copy. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
