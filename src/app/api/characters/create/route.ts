import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/upstream-error";
import { createCharacterCard } from "@/lib/characters";
import { normalizeCharacterCard, type CharacterCardInput } from "@/lib/character-card";
import { readValidatedImage } from "@/lib/image-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_AVATAR_BYTES = 10 * 1024 * 1024;

/**
 * Create a custom character. Accepts multipart form data:
 *   - `payload`: JSON-encoded CharacterCardInput (all the card fields)
 *   - `avatar`:  optional image File (PNG / JPG / WebP)
 *
 * The card is stored char-natively: the avatar blob and the card JSON become
 * content-addressed records, seeded into a new lineage (no PNG-embedding step).
 * We hand the derived character id (the lineageId) back to the client.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch (err) {
    const message = publicErrorMessage(err, "Invalid form data");
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const rawPayload = form.get("payload");
  if (typeof rawPayload !== "string") {
    return NextResponse.json(
      { error: "Missing 'payload' field (JSON character data)" },
      { status: 400 }
    );
  }

  let parsed: Partial<CharacterCardInput>;
  try {
    parsed = JSON.parse(rawPayload) as Partial<CharacterCardInput>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON in 'payload'" }, { status: 400 });
  }

  const input = normalizeCharacterCard(parsed);
  if (!input.name) {
    return NextResponse.json({ error: "Name is required." }, { status: 400 });
  }

  const avatarField = form.get("avatar");
  let avatar: File | null = null;
  if (avatarField instanceof File && avatarField.size > 0) {
    // Enforce the size cap (413) AND that it's really an image (415) — the bytes
    // are re-read from the File inside createCharacterCard (a Blob re-reads fine).
    const valid = await readValidatedImage(avatarField, MAX_AVATAR_BYTES);
    if (!valid.ok) {
      return NextResponse.json({ error: valid.message }, { status: valid.status });
    }
    avatar = avatarField;
  }

  try {
    const { characterId, avatarFile } = await createCharacterCard(userId, input, avatar);
    return NextResponse.json({ characterId, avatarFile });
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to create the character. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
