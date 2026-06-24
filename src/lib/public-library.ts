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
import { addPointer } from "./character-store";

/** Cache tag for the public library; revalidate with revalidateTag(PUBLIC_LIBRARY_TAG). */
export const PUBLIC_LIBRARY_TAG = "public-library";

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
export function publicLibraryUserId(): string | null {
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
      // be reachable while logged out.
      avatarPath: `/api/public-avatar/${encodeURIComponent(c.id)}`,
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
export async function fetchPublicAvatar(id: string): Promise<Response | null> {
  const publicId = publicLibraryUserId();
  if (!publicId) return null;
  const archived = await readArchivedIds(publicId);
  if (archived.has(id)) return null;
  return fetchAvatar(id);
}

/**
 * Give a user a public character so they can chat with it.
 *
 * The public card is ONE shared, content-addressed record; "cloning" just points
 * the user at the same cardId — no PNG/metadata copy. 1,000 users on one
 * character = 1,000 pointers + 1 record + 1 avatar blob. Returns the cardId, or
 * null if it isn't a live public character.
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
  await addPointer(userId, id, "public", Date.now());
  return id;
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
  characterId: string
): Promise<PublishOutcome> {
  const libraryId = publicLibraryUserId();
  if (!libraryId) return LIBRARY_UNCONFIGURED;

  // Confirm the source card really exists in the admin's own library.
  const source = await getCharacter(adminUserId, characterId);
  if (!source) {
    return { ok: false, status: 404, error: "Character not found in your library." };
  }

  await addPointer(libraryId, characterId, "public", Date.now());
  await removeFromArchive(libraryId, characterId).catch(() => {});
  await setPublished(adminUserId, characterId, characterId);
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return { ok: true, publicId: characterId };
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
  characterId: string
): Promise<PublishOutcome> {
  const libraryId = publicLibraryUserId();
  if (!libraryId) return LIBRARY_UNCONFIGURED;

  const publicId = await getPublishedId(adminUserId, characterId);
  if (!publicId) {
    return { ok: false, status: 404, error: "This character is not published." };
  }

  await archiveCharacter(libraryId, publicId);
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return { ok: true, publicId };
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
  characterId: string,
  rawTags: string[]
): Promise<EditTagsOutcome> {
  const tags = normalizeTags(rawTags);

  const source = await getCharacter(adminUserId, characterId);
  if (!source) {
    return { ok: false, status: 404, error: "Character not found in your library." };
  }
  await writeCharacterTags(adminUserId, characterId, source.name, tags);

  // Best-effort sync of the published copy, when one exists.
  const libraryId = publicLibraryUserId();
  if (libraryId) {
    const publicId = await getPublishedId(adminUserId, characterId);
    if (publicId) {
      try {
        const copy = await getCharacter(libraryId, publicId);
        if (copy) await writeCharacterTags(libraryId, publicId, copy.name, tags);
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
  const [map, archived] = await Promise.all([
    readPublishMap(),
    readArchivedIds(libraryId),
  ]);
  const prefix = `${adminUserId}:`;
  const live = new Set<string>();
  for (const [key, publicId] of Object.entries(map)) {
    if (key.startsWith(prefix) && !archived.has(publicId)) {
      live.add(key.slice(prefix.length));
    }
  }
  return live;
}
