import { revalidateTag, unstable_cache } from "next/cache";
import { inArray } from "drizzle-orm";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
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
  getLineage,
} from "@/lib/characters/character-store";
import {
  archivePublished,
  getCatalogEntry,
  getVersionCardId,
  isCardPublished,
  listCatalog,
  listGenerableCatalog,
  listPublishedSourceLineageIds,
  setCatalogTags,
} from "@/lib/characters/published-catalog";
import { getCharacterPopularityMap } from "@/lib/discover/discover-popularity";
import type { StudioCommunityCharacter } from "@/lib/studio/studio-schema";
import { publishCharacter as publishCharacterVersion } from "@/lib/community/published-characters";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";
import { DISCOVER_REVALIDATE_SEC } from "@/lib/discover/discover-constants";
import { PUBLIC_LIBRARY_TAG } from "@/lib/characters/public-library-tag";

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
 * The studio's community browse set (slice 4): live catalog entries whose
 * creator opted in to image generation, resolved to display cards.
 *
 * Deliberately NOT behind `unstable_cache` (contrast `listPublicCharacters`):
 * a creator's flag flip and a moderation tombstone must disappear from the
 * browse surfaces on the next request, not a revalidate window later — the
 * liveness+flag predicate lives in the query (`listGenerableCatalog`), never
 * as a post-filter over a cached blob. Day-one this set is tiny (opt-in,
 * default off), so the read is cheap where it's mounted (studio room + home).
 *
 * Pre-ranked here (popularity desc → chats desc → name) so every surface
 * agrees without re-sorting; popularity's own short cache is fine — staleness
 * there reorders, never reveals.
 */
export async function listGenerableCharacters(
  userId: string,
): Promise<StudioCommunityCharacter[]> {
  const [entries, popularity] = await Promise.all([
    listGenerableCatalog(),
    getCharacterPopularityMap(),
  ]);
  // Creator attribution for the studio-home cards ("@handle · likes") — the
  // same public identity /c/[id] shows. One batched read over the source ids.
  const creatorIds = [...new Set(entries.map((e) => e.sourceUserId))];
  const handleRows =
    creatorIds.length > 0
      ? await db
          .select({ id: user.id, handle: user.handle })
          .from(user)
          .where(inArray(user.id, creatorIds))
      : [];
  const handleByUser = new Map(handleRows.map((r) => [r.id, r.handle]));
  const cards = await Promise.all(
    entries.map(async (e): Promise<StudioCommunityCharacter | null> => {
      const rec = await getCard(e.cardId);
      if (!rec) return null;
      const ch = publicCardToCharacter(rec, e);
      if (!ch) return null;
      return {
        publicId: e.publicId,
        name: ch.name,
        avatarPath: `/api/public-avatar/${encodeURIComponent(e.cardId)}`,
        tags: ch.tags,
        popularity: popularity[e.publicId] ?? 0,
        chatStarted: e.chatStartedCount,
        isMine: e.sourceUserId === userId,
        creatorHandle: handleByUser.get(e.sourceUserId) ?? null,
      };
    }),
  );
  return cards
    .filter((c): c is StudioCommunityCharacter => c !== null)
    .sort(
      (a, b) =>
        b.popularity - a.popularity ||
        b.chatStarted - a.chatStarted ||
        a.name.localeCompare(b.name),
    );
}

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
export async function clonePublicCharacter(
  userId: string,
  id: string,
  /** A published version seq (§3.1, decision 18: every version is chattable).
   *  Omitted = the current one, which is what the hero CTA always uses. */
  seq?: number,
): Promise<string | null> {
  const entry = await getCatalogEntry(id);
  if (!entry) return null; // unknown or unpublished → not a live public character
  // The AUTHOR starting a chat with their own publication (the /c/[id] CTA links
  // here with the catalog public_id, which /start's owned fast-path can't
  // resolve): reuse their source lineage instead of minting a duplicate clone.
  // Bare (latest) form only — `?v=` pins a specific snapshot, and the author's
  // lineage may sit on a different card. A source lineage deleted since publish
  // falls through to a normal clone.
  if (seq === undefined && entry.sourceUserId === userId) {
    const own = await getLineage(userId, entry.sourceLineageId);
    if (own) return own.id;
  }
  // An explicit version pins THAT snapshot's bytes instead of the current ones.
  // Unknown/out-of-range seq is the same miss as an unknown character — never a
  // silent fall back to the latest, which would quietly hand the visitor a
  // different character than the timeline link promised.
  let cardId = entry.cardId;
  if (seq !== undefined) {
    const versionCard = await getVersionCardId(id, seq);
    if (!versionCard) return null;
    cardId = versionCard;
  }
  // cardId is not unique across a user's lineages (the store dedups), so filter to
  // a `public`-sourced one and take the most-recent (findLineagesByCurrentCard
  // orders by addedAt desc) — a deterministic, good-enough idempotency key.
  const existing = (await findLineagesByCurrentCard(userId, cardId)).find(
    (l) => l.source === "public",
  );
  if (existing) return existing.id;
  const now = Date.now();
  await addPointer(userId, cardId, "public", now);
  return createLineage(userId, cardId, "public", now);
}

export type PublishOutcome =
  // seq + url ride along so this door returns the SAME shape as the user-facing
  // one (`CharacterPublishedSchema`) — the publish flow is one component with one
  // success handler, and it should not care which door answered it.
  | { ok: true; publicId: string; seq: number; url: string }
  | { ok: false; status: number; error: string };

/** Unpublish answers with the archived id alone — there is no version to report. */
export type UnpublishOutcome =
  | { ok: true; publicId: string }
  | { ok: false; status: number; error: string };

/**
 * Publish (or republish) a card from an admin's own library to Discover.
 *
 * Since slice 5a this is a THIN WRAPPER over the one publish core
 * (`community/published-characters.ts`), so the admin door and the user door
 * append the same version rows and run the same §10.1 screen. The only
 * difference is `avatarGate: false` — the §10.2 provenance gate is waived for
 * admin curation, which is the same grandfathering the pre-5a catalog got
 * (human review at curation time is what the gate approximates), and without it
 * the manual cold-start runbook (§11.3) could not import a single character.
 */
export async function publishCharacter(
  adminUserId: string,
  lineageId: string,
): Promise<PublishOutcome> {
  const result = await publishCharacterVersion(adminUserId, lineageId, { avatarGate: false });
  // `changed: false` (unchanged card) is deliberately reported as success here:
  // "Update on Discover" is an idempotent sync, and it has always returned the
  // stable public id. Only the user-facing door turns a no-op into a 409.
  if (result.ok) return { ok: true, publicId: result.publicId, seq: result.seq, url: result.url };
  switch (result.code) {
    case "not_found":
      return { ok: false, status: 404, error: "Character not found in your library." };
    case "removed":
      return { ok: false, status: 409, error: result.message };
    case "already_public":
      return { ok: false, status: 422, error: result.message };
    // Reachable from the admin door too: curation publishes a lineage, and an
    // admin can have remixed one (the H2 gate is not part of the §10.2
    // grandfathering — "tellable apart" is a property of the catalog, not of
    // who is publishing).
    case "remix_not_distinct":
      return { ok: false, status: 422, error: result.message };
    case "screen_refused":
      return { ok: false, status: 422, error: result.message };
    case "screen_unavailable":
      return { ok: false, status: 503, error: result.message };
    // The admin path passes avatarGate:false, so this is unreachable — but the
    // exhaustive switch is what makes a new refusal code a compile error here
    // instead of a silent 502.
    case "avatar_not_generated":
      return { ok: false, status: 422, error: result.message };
    default:
      return assertNever(result.code);
  }
}

/**
 * Unpublish: archive the catalog entry — instant, reversible (republish reuses the
 * id), and `listCatalog` already excludes archived rows. Users who cloned the card
 * keep their copies — that is correct and by design.
 */
export async function unpublishCharacter(
  adminUserId: string,
  lineageId: string,
): Promise<UnpublishOutcome> {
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
