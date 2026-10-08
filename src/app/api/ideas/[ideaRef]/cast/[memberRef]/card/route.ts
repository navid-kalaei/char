// PUT /api/ideas/[ideaRef]/cast/[memberRef]/card — the sheet's ✎
// commit: save the member's whole card as a NEW immutable snapshot (history
// appended, CAS on `baseCardId`). The member-scoped twin of the editor's
// `PUT /api/characters/[id]` — same multipart contract, same guards — so the
// creator wire never carries an internal lineage id:
//   - `payload`:    JSON-encoded CharacterCardInput
//   - `avatar`:     optional image File (unchanged avatar reuses the old blob)
//   - `baseCardId`: the snapshot the edit was based on (optimistic concurrency)
// A base that no longer matches → 409 `edit_conflict`; the pipeline holding
// the card → 409 `build_in_progress` (the CAS stays the hard guard).

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { buildHasExclusiveWrite } from "@/lib/characters/creator-build";
import { resolveCastMember } from "@/lib/characters/creator-store";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { updateCharacterCard, CharacterEditConflict } from "@/lib/characters/characters";
import {
  normalizeCharacterCard,
  CharacterCardInputSchema,
  cardBodyError,
} from "@/lib/characters/character-card";
import { readValidatedImage } from "@/lib/image-validation";
import { uploadContext } from "@/lib/images/upload-context";
import { enforceTransferLimit } from "@/lib/chat/chat-transfer-rate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_AVATAR_BYTES = 10 * 1024 * 1024;

interface Ctx {
  params: Promise<{ ideaRef: string; memberRef: string }>;
}

export const PUT = withUser(async (req, { params }: Ctx, userId) => {
  const { ideaRef, memberRef } = await params;
  const member = await resolveCastMember(
    userId,
    decodeURIComponent(ideaRef),
    decodeURIComponent(memberRef),
  );
  if (!member) return NextResponse.json({ error: "Cast member not found." }, { status: 404 });

  // The pipeline has exclusive write until every section lands. The CAS below
  // stays the hard guard; this is the honest 409 instead of a confusing
  // edit_conflict while the sheet is visibly still writing.
  if (await buildHasExclusiveWrite(userId, member.lineageId)) {
    return NextResponse.json(
      {
        error: "This character is still being built — edit it when the build lands.",
        code: "build_in_progress",
      },
      { status: 409 },
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, "Invalid form data") },
      { status: 400 },
    );
  }

  const rawPayload = form.get("payload");
  if (typeof rawPayload !== "string") {
    return NextResponse.json(
      { error: "Missing 'payload' field (JSON character data)" },
      { status: 400 },
    );
  }
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawPayload);
  } catch {
    return NextResponse.json({ error: "Invalid JSON in 'payload'" }, { status: 400 });
  }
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
    return NextResponse.json(
      { error: "Missing 'baseCardId' (the edited snapshot)." },
      { status: 400 },
    );
  }

  const avatarField = form.get("avatar");
  let avatar: Buffer | null = null;
  if (avatarField instanceof File && avatarField.size > 0) {
    // Untrusted bytes in, a sharp decode each — per-user + per-IP limited BEFORE
    // the decode, so rejected garbage spends the budget too.
    const limited = await enforceTransferLimit(req, userId, "image_upload");
    if (limited) return limited;
    const valid = await readValidatedImage(avatarField, MAX_AVATAR_BYTES, userId, uploadContext(req, "cast_card"));
    if (!valid.ok) {
      return NextResponse.json({ error: valid.message }, { status: valid.status });
    }
    avatar = valid.bytes;
  }

  try {
    const result = await updateCharacterCard(userId, member.lineageId, input, avatar, baseCardId);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof CharacterEditConflict) {
      return NextResponse.json({ error: err.message, code: "edit_conflict" }, { status: 409 });
    }
    const message = publicErrorMessage(err, "Failed to save the character. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
