import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { getLineage } from "@/lib/characters/character-store";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { createCharacterCard } from "@/lib/characters/characters";
import { normalizeCharacterCard, CharacterCardInputSchema, cardBodyError } from "@/lib/characters/character-card";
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
    const { characterId, cardId, avatarFile } = await createCharacterCard(userId, input, avatar);
    // `cardId` is the snapshot a follow-up PUT needs as `baseCardId` — the creator
    // early-creates (no avatar) to root image generation, then saves via update.
    //
    // `shortId` is the lineage's humane ref: what the client's links emit AND,
    // since §10 A2, the id its follow-up PUT addresses. It used to be `?? null`,
    // which was survivable while the PUT took the uuid — now a null would hand
    // the creator a ref that 404s its own save. The lineage was written one line
    // ago, so an unreadable one is a broken invariant, not an absent value:
    // fail loudly here rather than shipping a null the client can't use.
    const shortId = (await getLineage(userId, characterId))?.shortId;
    if (!shortId) throw new Error(`lineage ${characterId} has no short_id right after create`);
    return NextResponse.json({ characterId, shortId, cardId, avatarFile });
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to create the character. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
