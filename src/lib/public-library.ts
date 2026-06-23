import { revalidateTag, unstable_cache } from "next/cache";
import {
  deleteCharacterCard,
  fetchAvatarFromSt,
  getCharacter,
  listCharacters,
  normalizeTags,
  writeCharacterTags,
  type Character,
} from "./characters";
import { importCardFile } from "./import";
import { archiveCharacter, readArchivedIds, removeFromArchive } from "./character-archive";
import { getPublishedId, readPublishMap, setPublished } from "./publish-map";
import { nativeCharacters } from "./decouple-flags";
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
 * per-user ST access layer (stForCurrentUser → derived handle+password), so no
 * new isolation surface is introduced: it's just one more user id, pinned by
 * config instead of by session.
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
  return fetchAvatarFromSt(publicId, id);
}

/**
 * Copy a public character into a user's own library so they can chat with it.
 *
 * Chatting resolves the card from the caller's own isolated ST account
 * (getCharacter(userId, …)), so a public card a user doesn't own can't be used
 * directly. We clone it by pulling the shared account's card PNG (which embeds
 * the full V2/V3 character data) and importing it into the user's account — the
 * same path a manual card import takes. Returns the new id in the user's
 * library, or null if the source card or copy fails.
 */
export async function clonePublicCharacter(
  userId: string,
  id: string
): Promise<string | null> {
  const publicId = publicLibraryUserId();
  if (!publicId) return null;
  // Confirm the id really is a public character before copying anything.
  // Archived means unpublished: the card is hidden from Discover, and a deep
  // /start/<id> link must not remain a side door for new acquisitions.
  const source = await getCharacter(publicId, id);
  if (!source || source.archived) return null;

  if (nativeCharacters()) {
    // THE storage win: the public card is one shared, content-addressed record.
    // "Cloning" is just pointing the user at the same cardId — no PNG/metadata
    // copy. 1,000 users on one character = 1,000 pointers + 1 record + 1 blob.
    await addPointer(userId, id, "public", Date.now());
    return id;
  }

  const avatar = await fetchPublicAvatar(id);
  if (!avatar || !avatar.ok) return null;
  const buffer = await avatar.arrayBuffer();

  const result = await importCardFile(userId, buffer, `${id}.png`, { fileType: "png" });
  return result.ok ? result.characterId : null;
}

/**
 * Publishing — the exact reverse of clonePublicCharacter: an admin's card is
 * copied INTO the library account (card PNG → importCardFile), so curating
 * Discover no longer requires signing in as the shared account. The per-user
 * isolation model is untouched: there is no cross-account read and no
 * visibility flag — "published" is simply "a copy exists in the library
 * account", tracked by the publish-map registry (see publish-map.ts).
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
 * Publish (or republish) a card from an admin's own library to Discover.
 * Idempotent: if the card was published before, the existing public copy is
 * deleted first and replaced, so Update never produces duplicates — even when
 * the old copy sits archived after an unpublish.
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

  if (nativeCharacters()) {
    // Publishing a shared content-addressed record = point the library account
    // at the same cardId (no copy) + map it. Same content → same id, so republish
    // is idempotent (addPointer no-ops if present). A card the admin edited forks
    // to a new id, which becomes the new mapping here — no stale duplicate. If it
    // was previously unpublished (archived), un-archive so it goes live again.
    await addPointer(libraryId, characterId, "public", Date.now());
    await removeFromArchive(libraryId, characterId).catch(() => {});
    await setPublished(adminUserId, characterId, characterId);
    revalidateTag(PUBLIC_LIBRARY_TAG);
    return { ok: true, publicId: characterId };
  }

  // Republish-as-overwrite: drop the previous public copy (live or archived)
  // before importing, so re-publishing updates instead of duplicating.
  // Best-effort — the copy may have been removed from the library account
  // manually, and a dangling mapping must not block publishing.
  const existing = await getPublishedId(adminUserId, characterId);
  if (existing) {
    await deleteCharacterCard(libraryId, existing).catch((err) => {
      console.warn("[publish] previous public copy could not be deleted", err);
    });
  }

  const avatar = await fetchAvatarFromSt(adminUserId, characterId);
  if (!avatar || !avatar.ok) {
    return { ok: false, status: 502, error: "Could not read the character card. Try again." };
  }
  const buffer = await avatar.arrayBuffer();

  const result = await importCardFile(libraryId, buffer, `${characterId}.png`, {
    fileType: "png",
  });
  if (!result.ok) {
    return { ok: false, status: result.status, error: result.error };
  }

  await setPublished(adminUserId, characterId, result.characterId);
  revalidateTag(PUBLIC_LIBRARY_TAG);
  return { ok: true, publicId: result.characterId };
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
  revalidateTag(PUBLIC_LIBRARY_TAG);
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
    revalidateTag(PUBLIC_LIBRARY_TAG);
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
