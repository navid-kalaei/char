import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { buildHasExclusiveWrite } from "@/lib/characters/creator-build";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { readJsonBody } from "@/lib/validation";
import {
  characterToCardInput,
  deleteCharacterCard,
  getCharacterById,
  updateCharacterCard,
  CharacterEditConflict,
} from "@/lib/characters/characters";
import { resolveLineageRef, setLineageAvatarFocalY } from "@/lib/characters/character-store";
import { AvatarFocalYSchema } from "@/lib/characters/avatar-focal";
import { CharacterRenameSchema } from "@/lib/community/validators";
import { normalizeCharacterCard, CharacterCardInputSchema, cardBodyError } from "@/lib/characters/character-card";
import { archiveCharacter, restoreCharacter } from "@/lib/characters/character-archive";
import { LineageNotFoundError } from "@/lib/characters/character-store";
import { readValidatedImage } from "@/lib/image-validation";
import { LegalHoldError, legalHoldResponse } from "@/lib/community/legal-hold";
import { uploadContext } from "@/lib/images/upload-context";
import { enforceTransferLimit } from "@/lib/chat/chat-transfer-rate";
import { publishedStateForLineage } from "@/lib/characters/published-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_AVATAR_BYTES = 10 * 1024 * 1024;

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * `[id]` is the character's humane SHORT ref — the same one its page URL carries
 * (§10 A2: the uuid API currency is retired, so a ref copied out of a page URL
 * works here). Resolution is `userId`-scoped in the store, so another account's
 * real ref yields the identical 404 as a ref that never existed — A10's no-oracle
 * rule, and the reason this cannot be a bare `getCharacterById` on the raw segment.
 *
 * Returns the internal lineage id, which is what every store call below takes.
 */
async function lineageIdFrom(params: Ctx["params"], userId: string): Promise<string | null> {
  const ref = decodeURIComponent((await params).id);
  return (await resolveLineageRef(userId, ref))?.id ?? null;
}

/** A FUNCTION, not a shared constant: a NextResponse carries a body stream that
 *  can only be consumed once, so one instance returned from two handlers is a
 *  bug waiting for concurrent requests. */
const notFound = () => NextResponse.json({ error: "Character not found." }, { status: 404 });

/**
 * Edit a character the user owns ([id] = lineageId). Saves a NEW immutable
 * snapshot and moves the lineage's current pointer (history appended). Existing
 * chats stay pinned to their own snapshot. Mirrors the create endpoint's
 * multipart contract:
 *   - `payload`:    JSON-encoded CharacterCardInput
 *   - `avatar`:     optional image File (unchanged avatar reuses the old blob)
 *   - `baseCardId`: the snapshot the edit was based on (optimistic concurrency)
 * A base that no longer matches the lineage's current snapshot → 409.
 */
export const PUT = withUser(async (req, { params }: Ctx, userId) => {
  const lineageId = await lineageIdFrom(params, userId);
  if (!lineageId) return notFound();

  // Creator v2 §03: the pipeline has exclusive write until every section lands.
  // The CAS below stays the hard guard; this is the honest 409 instead of a
  // confusing edit_conflict while the sheet is visibly still writing.
  if (await buildHasExclusiveWrite(userId, lineageId)) {
    return NextResponse.json(
      { error: "This character is still being built — edit it when the build lands.", code: "build_in_progress" },
      { status: 409 },
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch (err) {
    return NextResponse.json({ error: publicErrorMessage(err, "Invalid form data") }, { status: 400 });
  }

  const rawPayload = form.get("payload");
  if (typeof rawPayload !== "string") {
    return NextResponse.json({ error: "Missing 'payload' field (JSON character data)" }, { status: 400 });
  }
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawPayload);
  } catch {
    return NextResponse.json({ error: "Invalid JSON in 'payload'" }, { status: 400 });
  }
  // rule 6: validate the body with zod (wrong types + over-cap prompt fields
  // rejected at the edge) BEFORE normalize defaults/clamps the rest.
  const validated = CharacterCardInputSchema.safeParse(rawJson);
  if (!validated.success) {
    return NextResponse.json({ error: cardBodyError(validated.error) }, { status: 400 });
  }
  const input = normalizeCharacterCard(validated.data);
  if (!input.name) {
    return NextResponse.json({ error: "Name is required." }, { status: 400 });
  }

  const baseCardId = form.get("baseCardId");
  if (typeof baseCardId !== "string" || !baseCardId) {
    return NextResponse.json({ error: "Missing 'baseCardId' (the edited snapshot)." }, { status: 400 });
  }

  const avatarField = form.get("avatar");
  let avatar: Buffer | null = null;
  if (avatarField instanceof File && avatarField.size > 0) {
    // A PUBLISHED character's portrait is generated on Char (§10.2): an upload
    // here could never go public and would only surface as a refusal at the
    // next republish, so it is refused at the door — the editor hides the
    // upload control for the same reason; this is the server's half. Live
    // publications only: a removed one can never republish, an archived one
    // is an admin matter.
    const published = await publishedStateForLineage(userId, lineageId);
    if (published && !published.removed && !published.archived) {
      return NextResponse.json(
        {
          error: "This character is public, so its portrait is generated on Char — pick or generate one instead of uploading.",
          code: "avatar_locked",
        },
        { status: 422 },
      );
    }
    // Size cap (413), magic bytes (415), then a full re-encode — the store gets
    // the CLEAN bytes, never the uploaded File.
    // Untrusted bytes in, a sharp decode each — per-user + per-IP limited BEFORE
    // the decode, so rejected garbage spends the budget too.
    const limited = await enforceTransferLimit(req, userId, "image_upload");
    if (limited) return limited;
    const valid = await readValidatedImage(avatarField, MAX_AVATAR_BYTES, userId, uploadContext(req, "character_avatar"));
    if (!valid.ok) {
      return NextResponse.json({ error: valid.message }, { status: valid.status });
    }
    avatar = valid.bytes;
  }

  try {
    const result = await updateCharacterCard(userId, lineageId, input, avatar, baseCardId);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof CharacterEditConflict) {
      return NextResponse.json({ error: err.message, code: "edit_conflict" }, { status: 409 });
    }
    const message = publicErrorMessage(err, "Failed to save the character. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});

/**
 * Narrow partial edits to a character. Exactly one field per call:
 *
 *   { archived: boolean }  archive / restore (reversible, char-side only)
 *   { name: string }       rename — was `POST /api/characters/[id]/rename`
 *   { avatarFocalY: number | null }  where the face sits in the avatar (audit M1).
 *                          Display-only, on the lineage — never a new version.
 *
 * The rename absorbed the verb route (§10 A5: CRUD never gets a verb; a narrow
 * field edit is what PATCH is FOR). It still exists as its own field rather than
 * folding into the PUT because PUT takes a multipart snapshot of the ENTIRE card,
 * and the publish modal that renames knows a name and nothing else — making it
 * reconstruct a card it never loaded is how a client silently clobbers fields it
 * did not know about. Underneath it is still an ordinary edit: the card is
 * re-read server-side, the name replaced, and a new immutable snapshot written
 * (identical bytes dedupe, so renaming to the same name is free).
 */
const PatchSchema = z.union([
  z.object({ archived: z.boolean() }),
  z.object({ name: CharacterRenameSchema.shape.name }),
  z.object({ avatarFocalY: AvatarFocalYSchema.nullable() }),
]);

export const PATCH = withUser(async (req, { params }: Ctx, userId) => {
  const id = await lineageIdFrom(params, userId);
  if (!id) return notFound();
  const parsed = await readJsonBody(req, PatchSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  if ("avatarFocalY" in body) {
    // Owner-scoped in the store: a lineage the caller doesn't own (or a
    // tombstone) updates nothing and reads as the same 404.
    const ok = await setLineageAvatarFocalY(userId, id, body.avatarFocalY);
    return ok ? NextResponse.json({ avatarFocalY: body.avatarFocalY }) : notFound();
  }

  if ("name" in body) {
    const character = await getCharacterById(userId, id);
    if (!character) return notFound();
    // Creator v2 §03: the build pipeline has exclusive write until every section lands.
    if (await buildHasExclusiveWrite(userId, id)) {
      return NextResponse.json(
        { error: "This character is still being built.", code: "build_in_progress" },
        { status: 409 },
      );
    }
    try {
      const result = await updateCharacterCard(
        userId,
        id,
        { ...characterToCardInput(character), name: body.name },
        null,
        character.cardId,
      );
      return NextResponse.json({ name: body.name, cardId: result.cardId });
    } catch (err) {
      if (err instanceof CharacterEditConflict) {
        return NextResponse.json({ error: err.message, code: "edit_conflict" }, { status: 409 });
      }
      const message = publicErrorMessage(err, "Failed to rename the character. Try again.");
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  try {
    if (body.archived) {
      await archiveCharacter(userId, id);
    } else {
      await restoreCharacter(userId, id);
    }
    return NextResponse.json({ id, archived: body.archived });
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to update the character. Try again.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
});

/**
 * Permanently delete a character (irreversible). Its char-side chats go with it
 * unless `?keep=chats` asks to spare them.
 *
 * The option stays in the QUERY rather than moving to the body (§14.5, the
 * half-accepted S8): DELETE bodies are legal HTTP but unreliable across proxies
 * and clients, so this is the one sanctioned behaviour flag left in a query
 * string. `keep=chats` replaces `deleteChats=false` — a positive noun instead of
 * a double-negative boolean (§10.7: camelCase params die).
 */
export const DELETE = withUser(async (req, { params }: Ctx, userId) => {
  const id = await lineageIdFrom(params, userId);
  if (!id) return notFound();
  const deleteChats = new URL(req.url).searchParams.get("keep") !== "chats";
  try {
    await deleteCharacterCard(userId, id, { deleteChats });
    return NextResponse.json({ id, deleted: true });
  } catch (err) {
    // Not owned (or already gone) → 404, indistinguishable from "never existed".
    if (err instanceof LineageNotFoundError) {
      return NextResponse.json({ error: "Character not found." }, { status: 404 });
    }
    if (err instanceof LegalHoldError) return legalHoldResponse();
    const message = publicErrorMessage(err, "Failed to delete the character. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
