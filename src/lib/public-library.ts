import { unstable_cache } from "next/cache";
import {
  fetchAvatarFromSt,
  getCharacter,
  listCharacters,
  type Character,
} from "./characters";
import { importCardFile } from "./import";

/** Cache tag for the public library; revalidate with revalidateTag(PUBLIC_LIBRARY_TAG). */
export const PUBLIC_LIBRARY_TAG = "public-library";

/**
 * The PUBLIC library.
 *
 * "Public" characters are NOT read from individual users' data — that would
 * violate the per-user isolation the whole system rests on (see user-paths.ts).
 * Instead, public characters come from a single, dedicated, admin-managed loob
 * account whose character library *is* the public set. An admin curates it by
 * signing in as that account and creating/importing characters like any other
 * user; everything below just reads that one fixed account server-side.
 *
 * The account is identified by PUBLIC_LIBRARY_USER_ID — a loob user id resolved
 * from the server's env, NEVER from request input. It feeds the exact same
 * per-user ST access layer (stForCurrentUser → derived handle+password), so no
 * new isolation surface is introduced: it's just one more user id, pinned by
 * config instead of by session.
 *
 * To set up the public library:
 *   1. Sign up a normal loob account to act as the shared library.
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

/** Stream a public character's avatar PNG from the shared account. */
export async function fetchPublicAvatar(id: string): Promise<Response | null> {
  const publicId = publicLibraryUserId();
  if (!publicId) return null;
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
  const source = await getCharacter(publicId, id);
  if (!source) return null;

  const avatar = await fetchPublicAvatar(id);
  if (!avatar || !avatar.ok) return null;
  const buffer = await avatar.arrayBuffer();

  const result = await importCardFile(userId, buffer, `${id}.png`, "png");
  return result.ok ? result.characterId : null;
}
