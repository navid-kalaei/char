import { revalidateTag, unstable_cache } from "next/cache";
import type { AvatarSize } from "@/lib/images/blobs";
import type { AvatarStream } from "@/lib/characters/character-store";
import {
  fetchAvatar,
  getCharacterById,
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
  setLineageUnlock,
} from "@/lib/characters/character-store";
import { canUseCharacter } from "@/lib/community/character-unlocks";
import type { PriceView } from "@/lib/community/character-pricing";
import {
  getCatalogEntry,
  getVersionCardId,
  isCardPublished,
  listCatalog,
  listPublishedSourceRefs,
  setCatalogTags,
} from "@/lib/characters/published-catalog";
import { publishedSearchText } from "@/lib/discover/search-text";
import { publishCharacter as publishCharacterVersion } from "@/lib/community/published-characters";
import { attributionUsers } from "@/lib/community/profiles";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";
import { DISCOVER_REVALIDATE_SEC } from "@/lib/discover/discover-constants";
import { PUBLIC_LIBRARY_TAG } from "@/lib/characters/public-library-tag";
import { publicAvatarApi } from "@/lib/api-urls";
import { MS_PER_DAY, nowMs } from "@/lib/now";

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
      // The default /api/avatars route is the viewer's OWN library (auth-gated);
      // public cards must resolve against the shared, content-addressed bytes and
      // be reachable while logged out. Keyed by the snapshot cardId, not the id.
      return { ...ch, avatarPath: publicAvatarApi(e.cardId) };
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
 * Today's spotlight for the welcome email — the rule Discover's top tile uses
 * (featured picks, else the whole catalog; a daily index over a stable order),
 * so the mail and the homepage agree on who's "today". Null when the catalog
 * is empty or the card can't be read; the mail then just has no portrait.
 * NOT behind `unstable_cache`: it runs from an auth hook, outside any page's
 * cache scope, and one catalog read per signup is nothing.
 */
export async function spotlightCharacterForEmail(): Promise<{
  name: string;
  cardId: string;
  publicId: string;
} | null> {
  const entries = await listCatalog();
  const featured = entries.filter((e) => e.featuredAt !== null);
  const pool = (featured.length ? featured : entries)
    .slice()
    .sort((a, b) => a.publicId.localeCompare(b.publicId));
  if (!pool.length) return null;
  const entry = pool.at(Math.floor(nowMs() / MS_PER_DAY) % pool.length);
  if (!entry) return null;
  const name = (await getCard(entry.cardId))?.card.name?.trim();
  return name ? { name, cardId: entry.cardId, publicId: entry.publicId } : null;
}

/**
 * Stream a public character's avatar (the `size` derivative, else the PNG
 * master — see fetchAvatar). Gated on the card being LIVE in the catalog:
 * unpublish (archive) must mean the bytes are no longer publicly reachable, not
 * just hidden from the grid, at every size. `cardId` = the content hash.
 */
export async function fetchPublicAvatar(cardId: string, size?: AvatarSize): Promise<AvatarStream | null> {
  if (!(await isCardPublished(cardId))) return null;
  return fetchAvatar(cardId, size);
}

/**
 * Give a user a public character so they can chat with it.
 *
 * `id` is the catalog `public_id` (the Discover / `/start/[id]` target). The
 * public card is ONE shared, content-addressed record; the clone shares that
 * cardId (no PNG/metadata copy) but gets its OWN new lineage so the user can edit
 * it independently. `not_found` = not a live public character. `locked` = a
 * PAID character the caller has not unlocked (`canUseCharacter`): nothing is
 * written. Idempotent: an existing un-edited public clone is reused.
 */
export type CloneResult =
  | { ok: true; lineageId: string; ref: string }
  | { ok: false; code: "not_found" }
  | { ok: false; code: "locked"; price: PriceView };

export async function clonePublicCharacter(
  userId: string,
  id: string,
  /** A published version seq (§3.1, decision 18: every version is chattable).
   *  Omitted = the current one, which is what the hero CTA always uses. */
  seq?: number,
): Promise<CloneResult> {
  const entry = await getCatalogEntry(id);
  if (!entry) return { ok: false, code: "not_found" }; // unknown or unpublished
  // The AUTHOR starting a chat with their own publication (the /c/[id] CTA links
  // here with the catalog public_id, which /start's owned fast-path can't
  // resolve): reuse their source lineage instead of minting a duplicate clone.
  // Bare (latest) form only — `?v=` pins a specific snapshot, and the author's
  // lineage may sit on a different card. A source lineage deleted since publish
  // falls through to a normal clone.
  if (seq === undefined && entry.sourceUserId === userId) {
    const own = await getLineage(userId, entry.sourceLineageId);
    if (own) return { ok: true, lineageId: own.id, ref: own.shortId };
  }
  // An explicit version pins THAT snapshot's bytes instead of the current ones.
  // Unknown/out-of-range seq is the same miss as an unknown character — never a
  // silent fall back to the latest, which would quietly hand the visitor a
  // different character than the timeline link promised.
  let cardId = entry.cardId;
  if (seq !== undefined) {
    const versionCard = await getVersionCardId(id, seq);
    if (!versionCard) return { ok: false, code: "not_found" };
    cardId = versionCard;
  }
  // The paywall. Before the reuse lookup on purpose: a locked caller gets no
  // lineage handed back through this door, old or new. An unlock covers every
  // version, so `seq` does not change the answer.
  const access = await canUseCharacter(userId, entry);
  if (!access.ok) return { ok: false, code: "locked", price: access.price };
  // cardId is not unique across a user's lineages (the store dedups), so filter to
  // a `public`-sourced one and take the most-recent (findLineagesByCurrentCard
  // orders by addedAt desc) — a deterministic, good-enough idempotency key.
  const existing = (await findLineagesByCurrentCard(userId, cardId)).find(
    (l) => l.source === "public",
  );
  if (existing) {
    // A re-purchase after a refund is a new unlock row: keep the copy's stamp
    // pointing at the one it is held under now.
    if (access.unlockId && existing.unlockId !== access.unlockId) {
      await setLineageUnlock(userId, existing.id, access.unlockId);
    }
    return { ok: true, lineageId: existing.id, ref: existing.shortId };
  }
  const now = Date.now();
  await addPointer(userId, cardId, "public", now);
  // `createLineage` hands back both halves, so no caller has to re-read the row
  // it just wrote just to learn its humane ref. A copy of a paid character is
  // born stamped with its unlock.
  const made = await createLineage(userId, cardId, "public", now, undefined, access.unlockId);
  return { ok: true, lineageId: made.id, ref: made.shortId };
}

export type PublishOutcome =
  // seq + url ride along so this door returns the SAME shape as the user-facing
  // one (`CharacterPublishedSchema`) — the publish flow is one component with one
  // success handler, and it should not care which door answered it.
  | { ok: true; publicId: string; seq: number; url: string }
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
  /** The list price to publish under — `undefined` keeps the current one. */
  priceMicro?: number | null,
): Promise<PublishOutcome> {
  const result = await publishCharacterVersion(adminUserId, lineageId, { avatarGate: false, priceMicro });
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
    case "paid_source":
    case "price_refused":
      return { ok: false, status: 422, error: result.message };
    default:
      return assertNever(result.code);
  }
}

export type EditTagsOutcome =
  | { ok: true; tags: string[] }
  | { ok: false; status: number; error: string };

/**
 * Admin tag edit: overwrite a character's tags on the admin's own source card and
 * — when the card is published — on its public Discover copy too, keeping the two
 * in sync. The source write
 * is authoritative; the catalog sync is best-effort (a later republish re-captures
 * the tags anyway). The source account is always the calling admin's own.
 */
export async function editCharacterTags(
  adminUserId: string,
  lineageId: string,
  rawTags: string[],
): Promise<EditTagsOutcome> {
  const tags = normalizeTags(rawTags);
  const source = await getCharacterById(adminUserId, lineageId);
  if (!source) {
    return { ok: false, status: 404, error: "Character not found in your library." };
  }
  await writeCharacterTags(adminUserId, lineageId, source.name, tags);
  // Best-effort sync of the published copy (no-op when not published). The
  // search haystack follows the tags: same handle rule as the publish core.
  const handle = (await attributionUsers([adminUserId])).get(adminUserId)?.handle ?? null;
  try {
    await setCatalogTags(adminUserId, lineageId, tags, publishedSearchText({ ...source, tags }, handle));
  } catch (err) {
    reportError("public-library.editCharacterTags.sync", err, { lineageId });
  }
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return { ok: true, tags };
}

/**
 * The admin's character refs that are currently LIVE on Discover — drives the
 * "Published ✓" badge on the admin's own library grid.
 */
export async function listPublishedSourceIds(adminUserId: string): Promise<Set<string>> {
  return listPublishedSourceRefs(adminUserId);
}
