import { revalidateTag, unstable_cache } from "next/cache";
import {
  fetchAvatar,
  getCharacter,
  normalizeTags,
  publicCardToCharacter,
  writeCharacterTags,
  type Character,
} from "@/lib/characters/characters";
import {
  addPointer,
  createLineage,
  findLineagesByCurrentCard,
  getCard,
} from "@/lib/characters/character-store";
import {
  archivePublished,
  getCatalogEntry,
  isCardPublished,
  listCatalog,
  listPublishedSourceLineageIds,
  setCatalogTags,
  upsertPublished,
} from "@/lib/characters/published-catalog";
import { reportError } from "@/lib/report-error";
import { DISCOVER_REVALIDATE_SEC } from "@/lib/discover/discover-constants";

/** Cache tag for the public library; revalidate with revalidateTag(PUBLIC_LIBRARY_TAG). */
const PUBLIC_LIBRARY_TAG = "public-library";

/**
 * The PUBLIC library = the Discover catalog.
 *
 * Discover characters come from the `published_character` catalog (see
 * `published-catalog.ts`), a self-contained table over content-addressed
 * `character_card` rows. It has NO owning user account — publishing is an admin
 * action that inserts a catalog row referencing the shared card. This replaces
 * the old "shared library user account" model (pinned by PUBLIC_LIBRARY_USER_ID),
 * which silently emptied Discover when that account was deleted by a reseed.
 *
 * Per-user isolation is untouched: the catalog is global, public data (never a
 * user's private library), and cloning still writes a normal per-user lineage.
 */

/**
 * Build the public character set from the catalog: each live entry's content-
 * addressed snapshot resolved to a Character, with avatars rewritten to the
 * auth-free public-avatar route so logged-out visitors can see them. A malformed
 * or missing card is skipped (never a broken Discover tile).
 */
async function buildPublicCharacters(): Promise<Character[]> {
  const entries = await listCatalog();
  const chars = await Promise.all(
    entries.map(async (e) => {
      const rec = await getCard(e.cardId);
      if (!rec) return null;
      const ch = publicCardToCharacter(rec, e);
      if (!ch) return null;
      // The default /api/avatar route is the viewer's OWN library (auth-gated);
      // public cards must resolve against the shared, content-addressed bytes and
      // be reachable while logged out. Keyed by the snapshot cardId, not the id.
      return { ...ch, avatarPath: `/api/public-avatar/${encodeURIComponent(e.cardId)}` };
    }),
  );
  return chars.filter((c): c is Character => c !== null);
}

/**
 * The public character set, cached. The catalog is admin-curated and changes
 * rarely, yet the homepage is the hottest, most-shared route. Cache behind a
 * short revalidate window; bust on demand with revalidateTag(PUBLIC_LIBRARY_TAG)
 * when an admin publishes/unpublishes/edits.
 */
export const listPublicCharacters = unstable_cache(
  buildPublicCharacters,
  ["public-characters"],
  { revalidate: DISCOVER_REVALIDATE_SEC, tags: [PUBLIC_LIBRARY_TAG] },
);

/**
 * Stream a public character's avatar PNG. Gated on the card being LIVE in the
 * catalog: unpublish (archive) must mean the bytes are no longer publicly
 * reachable, not just hidden from the grid. `cardId` = the content hash.
 */
export async function fetchPublicAvatar(cardId: string): Promise<Response | null> {
  if (!(await isCardPublished(cardId))) return null;
  return fetchAvatar(cardId);
}

/**
 * Give a user a public character so they can chat with it.
 *
 * `id` is the catalog `public_id` (the Discover / `/start/[id]` target). The
 * public card is ONE shared, content-addressed record; the clone shares that
 * cardId (no PNG/metadata copy) but gets its OWN new lineage so the user can edit
 * it independently. Returns the user's new lineageId, or null if it isn't a live
 * public character. Idempotent: an existing un-edited public clone is reused.
 */
export async function clonePublicCharacter(userId: string, id: string): Promise<string | null> {
  const entry = await getCatalogEntry(id);
  if (!entry) return null; // unknown or unpublished → not a live public character
  // cardId is not unique across a user's lineages (the store dedups), so filter to
  // a `public`-sourced one and take the most-recent (findLineagesByCurrentCard
  // orders by addedAt desc) — a deterministic, good-enough idempotency key.
  const existing = (await findLineagesByCurrentCard(userId, entry.cardId)).find(
    (l) => l.source === "public",
  );
  if (existing) return existing.id;
  const now = Date.now();
  await addPointer(userId, entry.cardId, "public", now);
  return createLineage(userId, entry.cardId, "public", now);
}

export type PublishOutcome =
  | { ok: true; publicId: string }
  | { ok: false; status: number; error: string };

/**
 * Publish (or republish) a card from an admin's own library to Discover. Inserts
 * (or updates) a catalog row referencing the CURRENT content-addressed snapshot —
 * no user account involved. Idempotent per source lineage: republish updates the
 * same catalog row (same `public_id`), a card the admin edited moves it to the new
 * snapshot, and a previously-unpublished (archived) entry is un-archived.
 */
export async function publishCharacter(
  adminUserId: string,
  lineageId: string,
): Promise<PublishOutcome> {
  const source = await getCharacter(adminUserId, lineageId);
  if (!source) {
    return { ok: false, status: 404, error: "Character not found in your library." };
  }
  const publicId = await upsertPublished({
    sourceUserId: adminUserId,
    sourceLineageId: lineageId,
    cardId: source.cardId,
    // Capture the admin's current tags so Discover shows what they see (card tags
    // or a lineage override); editCharacterTags keeps it in sync afterwards.
    tagsOverride: source.tags ?? null,
  });
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return { ok: true, publicId };
}

/**
 * Unpublish: archive the catalog entry — instant, reversible (republish reuses the
 * id), and `listCatalog` already excludes archived rows. Users who cloned the card
 * keep their copies — that is correct and by design.
 */
export async function unpublishCharacter(
  adminUserId: string,
  lineageId: string,
): Promise<PublishOutcome> {
  const publicId = await archivePublished(adminUserId, lineageId);
  if (!publicId) {
    return { ok: false, status: 404, error: "This character is not published." };
  }
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return { ok: true, publicId };
}

export type EditTagsOutcome =
  | { ok: true; tags: string[] }
  | { ok: false; status: number; error: string };

/**
 * Admin tag edit: overwrite a character's tags on the admin's own source card and
 * — when the card is published — on its public Discover copy too, keeping the two
 * in sync. NSFW marking rides this path (the reserved `nsfw` tag). The source write
 * is authoritative; the catalog sync is best-effort (a later republish re-captures
 * the tags anyway). The source account is always the calling admin's own.
 */
export async function editCharacterTags(
  adminUserId: string,
  lineageId: string,
  rawTags: string[],
): Promise<EditTagsOutcome> {
  const tags = normalizeTags(rawTags);
  const source = await getCharacter(adminUserId, lineageId);
  if (!source) {
    return { ok: false, status: 404, error: "Character not found in your library." };
  }
  await writeCharacterTags(adminUserId, lineageId, source.name, tags);
  // Best-effort sync of the published copy (no-op when not published).
  try {
    await setCatalogTags(adminUserId, lineageId, tags);
  } catch (err) {
    reportError("public-library.editCharacterTags.sync", err, { lineageId });
  }
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return { ok: true, tags };
}

/**
 * The admin's source lineage ids that are currently LIVE on Discover — drives the
 * "Published ✓" badge on the admin's own library grid.
 */
export async function listPublishedSourceIds(adminUserId: string): Promise<Set<string>> {
  return listPublishedSourceLineageIds(adminUserId);
}
