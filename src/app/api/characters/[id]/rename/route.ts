import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import {
  CharacterEditConflict,
  characterToCardInput,
  getCharacter,
  updateCharacterCard,
} from "@/lib/characters/characters";
import { CharacterRenameSchema } from "@/lib/community/validators";
import { buildHasExclusiveWrite } from "@/lib/characters/creator-build";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Rename one of the caller's characters — nothing else ([id] = lineage id).
 *
 * This exists for the H2 distinctness gate's one-tap fix (slice 5b): the publish
 * modal knows a name and nothing else, while the full editor endpoint (`PUT
 * /api/characters/[id]`) takes a multipart snapshot of the ENTIRE card. Making
 * the modal reconstruct a card it never loaded — to change one field — is how a
 * client ends up silently clobbering fields it didn't know about.
 *
 * It is still an ordinary edit underneath: the card is re-read server-side, the
 * name replaced, and `updateCharacterCard` writes a new immutable snapshot and
 * moves the lineage (existing chats stay pinned to theirs). Identical bytes
 * dedupe to a no-op, so renaming to the same name is free.
 */
export const POST = withUser(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const lineageId = decodeURIComponent((await params).id);
  const parsed = await readJsonBody(req, CharacterRenameSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  // userId-scoped: a foreign or unknown lineage is the same 404 (rule 6).
  const character = await getCharacter(userId, lineageId);
  if (!character) return NextResponse.json({ error: "Character not found." }, { status: 404 });

  // Creator v2 §03: the build pipeline has exclusive write until every section lands.
  if (await buildHasExclusiveWrite(userId, lineageId)) {
    return NextResponse.json(
      { error: "This character is still being built.", code: "build_in_progress" },
      { status: 409 },
    );
  }

  try {
    const result = await updateCharacterCard(
      userId,
      lineageId,
      { ...characterToCardInput(character), name: parsed.data.name },
      null,
      character.cardId,
    );
    return NextResponse.json({ name: parsed.data.name, cardId: result.cardId });
  } catch (err) {
    if (err instanceof CharacterEditConflict) {
      return NextResponse.json({ error: err.message, code: "edit_conflict" }, { status: 409 });
    }
    const message = publicErrorMessage(err, "Failed to rename the character. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
