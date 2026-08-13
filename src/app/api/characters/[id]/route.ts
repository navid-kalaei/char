import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { buildHasExclusiveWrite } from "@/lib/characters/creator-build";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { readJsonBody } from "@/lib/validation";
import {
  deleteCharacterCard,
  updateCharacterCard,
  CharacterEditConflict,
} from "@/lib/characters/characters";
import { normalizeCharacterCard, CharacterCardInputSchema, cardBodyError } from "@/lib/characters/character-card";
import { archiveCharacter, restoreCharacter } from "@/lib/characters/character-archive";
import { LineageNotFoundError } from "@/lib/characters/character-store";
import { readValidatedImage } from "@/lib/image-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_AVATAR_BYTES = 10 * 1024 * 1024;

interface Ctx {
  params: Promise<{ id: string }>;
}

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
  const lineageId = decodeURIComponent((await params).id);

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
  let avatar: File | null = null;
  if (avatarField instanceof File && avatarField.size > 0) {
    // Enforce the size cap (413) AND that it's really an image (415) — the bytes
    // are re-read from the File inside updateCharacterCard (a Blob re-reads fine).
    const valid = await readValidatedImage(avatarField, MAX_AVATAR_BYTES);
    if (!valid.ok) {
      return NextResponse.json({ error: valid.message }, { status: valid.status });
    }
    avatar = avatarField;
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
 * Archive or restore a character (reversible, char-side only).
 * Body: { archived: boolean }.
 */
export const PATCH = withUser(async (req, { params }: Ctx, userId) => {
  const id = decodeURIComponent((await params).id);
  const parsed = await readJsonBody(req, z.object({ archived: z.boolean() }));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;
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
 * Permanently delete a character (irreversible). Also clears its char-side
 * chats unless ?deleteChats=false is passed.
 */
export const DELETE = withUser(async (req, { params }: Ctx, userId) => {
  const id = decodeURIComponent((await params).id);
  const deleteChats = new URL(req.url).searchParams.get("deleteChats") !== "false";
  try {
    await deleteCharacterCard(userId, id, { deleteChats });
    return NextResponse.json({ id, deleted: true });
  } catch (err) {
    // Not owned (or already gone) → 404, indistinguishable from "never existed".
    if (err instanceof LineageNotFoundError) {
      return NextResponse.json({ error: "Character not found." }, { status: 404 });
    }
    const message = publicErrorMessage(err, "Failed to delete the character. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
