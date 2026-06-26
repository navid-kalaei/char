import { revalidateTag, unstable_cache } from "next/cache";
import {
  fetchAvatar,
  getCharacter,
  listCharacters,
  normalizeTags,
  writeCharacterTags,
  type Character,
} from "./characters";
import { archiveCharacter, readArchivedIds, removeFromArchive } from "./character-archive";
import { getPublishedId, readPublishMap, setPublished } from "./publish-map";
import {
  addPointer,
  createLineage,
  findLineagesByCurrentCard,
  listLineages,
  setLineageCurrent,
  type Lineage,
} from "./character-store";

/** The library lineage whose CURRENT snapshot is `cardId` (the publish map stores
 *  the published cardId as public_id; we resolve it to the lineage at runtime via
 *  the env-pinned library account). Null if none. */
async function libraryLineageForCard(
  libraryId: string,
  cardId: string
): Promise<Lineage | null> {
  return (await findLineagesByCurrentCard(libraryId, cardId))[0] ?? null;
}

/** Cache tag for the public library; revalidate with revalidateTag(PUBLIC_LIBRARY_TAG). */
const PUBLIC_LIBRARY_TAG = "public-library";

/**
 * The PUBLIC library.
 *
 * "Public" characters are NOT read from individual users' data — that would
 * violate the per-user isolation the whole system rests on (see user-paths.ts).
 * Instead, public characters come from a single, dedicated, admin-managed char
 * account whose character library *is* the public set. An admin curates it by
 * signing in as that account and creating/importing characters like any other
 * user; everything below just reads that one fixed account server-side.
 *
 * The account is identified by PUBLIC_LIBRARY_USER_ID — a char user id resolved
 * from the server's env, NEVER from request input. It feeds the exact same
 * per-user character store, so no new isolation surface is introduced: it's just
 * one more user id, pinned by config instead of by session.
 *
 * To set up the public library:
 *   1. Sign up a normal char account to act as the shared library.
 *   2. Find its user id (the admin /users page, or the auth DB).
 *   3. Set PUBLIC_LIBRARY_USER_ID to that id and restart.
 *   4. Sign in as that account and create/import the characters you want public.
 */

/** The configured public-library account id, or null when unconfigured. */
function publicLibraryUserId(): string | null {
  return process.env.PUBLIC_LIBRARY_USER_ID || null;
}

/**
 * Build the public character set: the shared account's (non-archived) library,
 * with avatars rewritten to the auth-free public-avatar route so logged-out
 * visitors can see them. Returns [] when no public account is configured.
 *
 * Keyed only by the env-pinned PUBLIC_LIBRARY_USER_ID (never request input), so
 * the result is identical for every visitor — which is exactly what makes it
 * safe to cache process-wide below.
 */
async function buildPublicCharacters(): Promise<Character[]> {
  const publicId = publicLibraryUserId();
  if (!publicId) return [];
  const characters = await listCharacters(publicId);
  return characters
    .filter((c) => !c.archived)
    .map((c) => ({
      ...c,
      // The default /api/avatar route serves the *viewer's* library and is
      // auth-gated; public cards must resolve against the shared account and
      // be reachable while logged out. Avatars are content-addressed bytes →
      // keyed by the snapshot cardId, not the lineage id.
      avatarPath: `/api/public-avatar/${encodeURIComponent(c.cardId)}`,
    }));
}

/**
 * The public character set, cached. The library is admin-curated and changes
 * rarely, yet the homepage is the hottest, most-shared route and re-read the
 * entire shared library from SillyTavern on every visit. Cache it behind a
 * short revalidate window so repeat visits skip the ST round-trip + card
 * parsing. Safe to share across users: the source is the env-pinned public
 * account, not the viewer (see buildPublicCharacters). Bust on demand with
 * revalidateTag(PUBLIC_LIBRARY_TAG) when an admin edits the library.
 */
export const listPublicCharacters = unstable_cache(
  buildPublicCharacters,
  ["public-characters"],
  { revalidate: 300, tags: [PUBLIC_LIBRARY_TAG] }
);

/**
 * Stream a public character's avatar PNG from the shared account. Archived
 * (unpublished) cards are withheld: this route is auth-free, and unpublish
 * must mean the card is no longer publicly reachable — not just hidden from
 * the grid.
 */
export async function fetchPublicAvatar(cardId: string): Promise<Response | null> {
  const libraryId = publicLibraryUserId();
  if (!libraryId) return null;
  // Withhold if the library lineage for this snapshot is archived (unpublished).
  // archived is keyed by lineageId now, so map the cardId → its library lineage.
  const lineage = await libraryLineageForCard(libraryId, cardId);
  if (lineage) {
    const archived = await readArchivedIds(libraryId);
    if (archived.has(lineage.id)) return null;
  }
  return fetchAvatar(cardId);
}

/**
 * Give a user a public character so they can chat with it.
 *
 * The public card is ONE shared, content-addressed record; the clone shares that
 * cardId (no PNG/metadata copy) but gets its OWN new lineage so the user can edit
 * it independently of the public original. `id` is the public lineageId; returns
 * the user's new lineageId, or null if it isn't a live public character.
 */
export async function clonePublicCharacter(
  userId: string,
  id: string
): Promise<string | null> {
  const publicId = publicLibraryUserId();
  if (!publicId) return null;
  // Archived means unpublished: hidden from Discover, and a deep /start/<id>
  // link must not remain a side door for new acquisitions.
  const source = await getCharacter(publicId, id);
  if (!source || source.archived) return null;
  // Idempotent: if the user already has an un-edited public clone of this exact
  // snapshot, reuse it rather than piling up duplicate library entries. cardId is
  // not unique across a user's lineages (the store dedups), so filter to a
  // `public`-sourced one and take the most-recent (findLineagesByCurrentCard
  // orders by addedAt desc) — a deterministic, good-enough idempotency key.
  const existing = (await findLineagesByCurrentCard(userId, source.cardId)).find(
    (l) => l.source === "public"
  );
  if (existing) return existing.id;
  const now = Date.now();
  await addPointer(userId, source.cardId, "public", now);
  return createLineage(userId, source.cardId, "public", now);
}

/**
 * Publishing points the library account at the admin's shared card record — no
 * copy, just a pointer + the publish-map entry. Per-user isolation is untouched:
 * "published" = "the library account points at this card".
 */

export type PublishOutcome =
  | { ok: true; publicId: string }
  | { ok: false; status: number; error: string };

const LIBRARY_UNCONFIGURED: PublishOutcome = {
  ok: false,
  status: 503,
  error:
    "The public library is not configured — set PUBLIC_LIBRARY_USER_ID on the server to enable publishing.",
};

/**
 * Publish (or republish) a card from an admin's own library to Discover. Points
 * the library account at the shared cardId (no copy) + maps it. Idempotent: same
 * content → same id, so republish no-ops; a card the admin edited forks to a new
 * id that becomes the new mapping. If previously unpublished (archived),
 * re-publishing un-archives it.
 */
export async function publishCharacter(
  adminUserId: string,
  lineageId: string
): Promise<PublishOutcome> {
  const libraryId = publicLibraryUserId();
  if (!libraryId) return LIBRARY_UNCONFIGURED;

  // Confirm the source lineage exists in the admin's own library; publish its
  // CURRENT snapshot (adopt §11: republish publishes what I have now).
  const source = await getCharacter(adminUserId, lineageId);
  if (!source) {
    return { ok: false, status: 404, error: "Character not found in your library." };
  }
  const cardId = source.cardId;
  const now = Date.now();
  await addPointer(libraryId, cardId, "public", now);

  // Reuse the existing library lineage (so republish updates one Discover entry
  // rather than creating duplicates); else create one. The publish map stores the
  // published cardId as public_id, resolved back to the lineage at runtime.
  const prevPublicCard = await getPublishedId(adminUserId, lineageId);
  const existing = prevPublicCard ? await libraryLineageForCard(libraryId, prevPublicCard) : null;
  if (existing) {
    if (existing.currentCardId !== cardId) await setLineageCurrent(existing.id, cardId, now);
    await removeFromArchive(libraryId, existing.id).catch(() => {});
  } else {
    await createLineage(libraryId, cardId, "public", now);
  }
  await setPublished(adminUserId, lineageId, cardId);
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return { ok: true, publicId: cardId };
}

/**
 * Unpublish: archive the public copy in the library account — instant,
 * reversible, and buildPublicCharacters already filters archived cards. The
 * mapping entry is deliberately KEPT: the archived copy still exists, so a
 * later republish must overwrite it rather than create a duplicate. Users who
 * cloned the card keep their copies — that is correct and by design.
 */
export async function unpublishCharacter(
  adminUserId: string,
  lineageId: string
): Promise<PublishOutcome> {
  const libraryId = publicLibraryUserId();
  if (!libraryId) return LIBRARY_UNCONFIGURED;

  const publicCard = await getPublishedId(adminUserId, lineageId);
  if (!publicCard) {
    return { ok: false, status: 404, error: "This character is not published." };
  }
  // TODO(review #6): libraryLineageForCard matches on CURRENT snapshot only, so
  // if the library lineage's currentCardId moved off `publicCard` (a republish
  // that wasn't re-mapped, or a lost row) this 404s and the character stays live
  // on Discover with no way to pull it here. A robust fix needs to find the
  // library lineage by a HISTORICAL snapshot (no store query for that yet).
  const libLineage = await libraryLineageForCard(libraryId, publicCard);
  if (!libLineage) {
    return { ok: false, status: 404, error: "This character is not published." };
  }
  await archiveCharacter(libraryId, libLineage.id);
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return { ok: true, publicId: publicCard };
}

export type EditTagsOutcome =
  | { ok: true; tags: string[] }
  | { ok: false; status: number; error: string };

/**
 * Admin tag edit: overwrite a character's tags on the admin's own source card
 * and — when the card is published — on its public Discover copy too, keeping
 * the two in sync. NSFW marking rides this path (the reserved `nsfw` tag added
 * by the editor). The source write is authoritative; a published-copy failure
 * is logged but does not fail the call (a later republish re-copies the
 * now-tagged source, so the copy self-heals). The source account is always the
 * calling admin's own (session-derived), never request input.
 */
export async function editCharacterTags(
  adminUserId: string,
  lineageId: string,
  rawTags: string[]
): Promise<EditTagsOutcome> {
  const tags = normalizeTags(rawTags);

  const source = await getCharacter(adminUserId, lineageId);
  if (!source) {
    return { ok: false, status: 404, error: "Character not found in your library." };
  }
  await writeCharacterTags(adminUserId, lineageId, source.name, tags);

  // Best-effort sync of the published copy, when one exists.
  const libraryId = publicLibraryUserId();
  if (libraryId) {
    const publicCard = await getPublishedId(adminUserId, lineageId);
    const libLineage = publicCard ? await libraryLineageForCard(libraryId, publicCard) : null;
    if (libLineage) {
      try {
        await writeCharacterTags(libraryId, libLineage.id, source.name, tags);
      } catch (err) {
        console.warn("[edit-tags] published copy could not be updated", err);
      }
    }
    revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  }

  return { ok: true, tags };
}

/**
 * Source ids of the admin's cards that are currently LIVE on Discover —
 * mapped in the publish registry AND not archived in the library account.
 * Drives the Publish / Published✓ button state in the admin library UI.
 * Empty when no library account is configured.
 */
export async function listPublishedSourceIds(adminUserId: string): Promise<Set<string>> {
  const libraryId = publicLibraryUserId();
  if (!libraryId) return new Set();
  const [map, archived, libLineages] = await Promise.all([
    readPublishMap(),
    readArchivedIds(libraryId),
    listLineages(libraryId),
  ]);
  // publish map values are published cardIds (public_id); archive is keyed by the
  // library lineageId — bridge the two via the library account's lineages. A
  // cardId is NOT unique across lineages (the store dedups), so map to the LIST
  // of library lineages sharing that snapshot, not a single one — else two
  // published library lineages on the same snapshot collapse and one source
  // shows the wrong "Published ✓" badge.
  const cardToLineages = new Map<string, string[]>();
  for (const l of libLineages) {
    const list = cardToLineages.get(l.currentCardId);
    if (list) list.push(l.id);
    else cardToLineages.set(l.currentCardId, [l.id]);
  }
  const prefix = `${adminUserId}:`;
  const live = new Set<string>();
  for (const [key, publicCard] of Object.entries(map)) {
    if (!key.startsWith(prefix)) continue;
    const libLineageIds = cardToLineages.get(publicCard) ?? [];
    if (libLineageIds.some((id) => !archived.has(id))) {
      live.add(key.slice(prefix.length)); // the admin's source lineageId
    }
  }
  return live;
}
