import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession, withUser } from "@/lib/auth/current-user";
import { libraryViewerFor, loadLibraryPage } from "@/lib/characters/library-page";
import { parseLibrarySort, parseStudioOrder } from "@/lib/characters/library-sort";
import { studioPickerPage } from "@/lib/studio/studio-picker";
import { normalizeQuery } from "@/lib/search-terms";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { getLineage } from "@/lib/characters/character-store";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { createCharacterCard } from "@/lib/characters/characters";
import { normalizeCharacterCard, CharacterCardInputSchema, cardBodyError } from "@/lib/characters/character-card";
import { readValidatedImage } from "@/lib/image-validation";
import { uploadContext } from "@/lib/images/upload-context";
import { enforceTransferLimit } from "@/lib/chat/chat-transfer-rate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_AVATAR_BYTES = 10 * 1024 * 1024;

const PageQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  /** `studio` = the studio picker's rows (`StudioPickerCharacter`) over the
   *  SAME ids, order and count as the cards. */
  shape: z.enum(["library", "studio"]).default("library"),
});

/** One page of the /characters grid (mobile M-24): `?sort=` (unknown → the
 *  default, like the page), `?q=` (search, M-26) and `?offset=`. The page renders the first page
 *  itself; "Show more" reads the rest here. `?shape=studio` serves the studio
 *  picker from the same `pageLineageIds` (its default sort is `studio`). */
export const GET = withUser(async (req, _ctx, userId) => {
  const params = new URL(req.url).searchParams;
  const parsed = PageQuerySchema.safeParse({
    offset: params.get("offset") ?? undefined,
    shape: params.get("shape") ?? undefined,
  });
  if (!parsed.success) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  // Clipped at the boundary (`normalizeQuery`); "" = no search.
  const q = normalizeQuery(params.get("q"));
  if (parsed.data.shape === "studio") {
    return NextResponse.json(
      await studioPickerPage(userId, parseStudioOrder(params.get("sort")), {
        offset: parsed.data.offset,
        limit: LIST_PAGE_SIZE,
        q,
      }),
    );
  }
  // withUser has already resolved this session; the viewer needs the whole
  // user (admin + 2FA state, name, handle), not just the id.
  const user = (await getSession())?.user;
  if (!user || user.id !== userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { items, total } = await loadLibraryPage(
    await libraryViewerFor(user),
    parseLibrarySort(params.get("sort")),
    { offset: parsed.data.offset, limit: LIST_PAGE_SIZE, q },
  );
  return NextResponse.json({ items, total });
});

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
  let avatar: Buffer | null = null;
  if (avatarField instanceof File && avatarField.size > 0) {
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
    // `cardId` is the snapshot a follow-up PUT needs as `baseCardId` — the creator
    // early-creates (no avatar) to root image generation, then saves via update.
    // `ref` is the lineage's humane id: what the client's links emit AND what its
    // follow-up PUT addresses (§10 A2). `createCharacterCard` returns it, so the
    // re-read that used to sit here — plus its "no short_id right after create"
    // invariant check — is gone: you cannot fail to read what you were handed.
    const { ref, cardId, avatarFile } = await createCharacterCard(userId, input, avatar);
    return NextResponse.json({ ref, cardId, avatarFile });
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to create the character. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
