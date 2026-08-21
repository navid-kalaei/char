// POST /api/images/[id]/avatar — "Set as avatar" (community slice 2c).
//
// Copies the generated image's BYTES into the avatar store (§10.3 crossover
// rule) for a character lineage or a persona. The target is explicit in the body
// rather than inferred from the image's own subject, because the pickers pull
// across subjects: slice 3 applies any generated image to a persona, and slice
// 3a's profile-avatar picker reads the user's whole set.
//
// Both the image and the target are re-resolved under the session user inside
// `applyImageAsAvatar` — a foreign id on EITHER side is the same 404.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { applyImageAsAvatar, type AvatarTarget } from "@/lib/images/library";
import { CharacterEditConflict } from "@/lib/characters/characters";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { resolvePersonaRef } from "@/lib/personas/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Exactly one target, named by its humane SHORT ref (§10 A2/A7 — the
 *  `characterLineageId`/`personaId` spellings died with the uuid currency). */
const BodySchema = z
  .object({
    characterRef: z.string().min(1).max(200).optional(),
    personaRef: z.string().min(1).max(200).optional(),
  })
  .refine(
    (b) => (b.characterRef ? 1 : 0) + (b.personaRef ? 1 : 0) === 1,
    "exactly one of characterRef or personaRef is required",
  );

export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const imageRef = decodeURIComponent((await params).id);
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  // Both resolvers are userId-scoped, so a foreign ref on either side is the
  // same 404 as an unknown one — the property this route already had, now
  // enforced one layer earlier.
  const target: AvatarTarget | null = parsed.data.characterRef
    ? await resolveLineageRef(userId, parsed.data.characterRef).then((r) =>
        r ? ({ kind: "character", characterLineageId: r.id } as const) : null,
      )
    : await resolvePersonaRef(userId, parsed.data.personaRef ?? "").then((r) =>
        r ? ({ kind: "persona", personaId: r.id } as const) : null,
      );
  if (!target) return NextResponse.json({ error: "Not found." }, { status: 404 });

  let result;
  try {
    result = await applyImageAsAvatar(userId, imageRef, target);
  } catch (err) {
    // Applying a character avatar writes a new card snapshot, so it races edits
    // in another tab exactly like a save does — surface the same 409 the editor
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
