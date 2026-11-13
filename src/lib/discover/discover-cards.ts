// The Discover card builder — ONE place turns catalog entries into the
// `DiscoverCardData` the grid renders, for both readers of the catalog: the
// page (every live character, for the unfiltered browse grid) and the search
// (`discover-search.ts`, one page of ids sorted in SQL). Everything a card
// carries beyond the card itself — gallery frames, creator byline, remix badge,
// story count, the viewer's saved/resume state — is batched here per call, so a
// search page costs the same handful of queries as the grid does, never one per
// card, and the two surfaces can't drift on what a card says.

import type { Character } from "@/lib/characters/characters";
import type { CatalogEntry } from "@/lib/characters/published-catalog";
import { publicAvatarApi } from "@/lib/api-urls";
import { attributionUsers } from "@/lib/community/profiles";
import { remixSourcesFor } from "@/lib/community/remix";
import { displayTags } from "@/lib/community/tags";
import { characterUnlockUrl, characterUrl, startChatUrl } from "@/lib/community/urls";
import { effectivePrice } from "@/lib/community/character-pricing";
import { listUnlockedPublicIds } from "@/lib/community/character-unlocks";
import { nowMs } from "@/lib/now";
import { listGalleryForCharacters } from "@/lib/community/gallery";
import { getCharacterStoryCountMap } from "@/lib/discover/discover-stories";
import type { DiscoverSearchRow } from "@/lib/discover/discover-search-row";
import { listPersonas } from "@/lib/personas/personas";
import { applyTemplating } from "@/lib/prompts/templating";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { chatUrl } from "@/lib/app-urls";
import type { Attribution } from "@/components/community/attribution-chip";
import type { CardGallery } from "@/components/discover/discover-card";

/** How much of the gallery feed one card build reads. The grid shows the
 *  live catalog, and every card wants a handful of shots — one capped feed
 *  query beats N per-character reads by the whole width of the grid. */
const GALLERY_FEED_FOR_CARDS = 600;
/** How many shots per character actually cross to the client — the card's
 *  carousel cycles these; the full gallery lives on the /c/ page. */
const CARD_GALLERY_WIRE_CAP = 8;

/** Who is looking: the per-viewer inputs a card needs. */
export interface DiscoverViewer {
  userId: string | null;
  /** `{{user}}` for blurb templating (`resolveUserName`). */
  userName: string;
}

/** A logged-out visitor: `{{user}}` resolves to the no-account fallback. */
export const GUEST_VIEWER: DiscoverViewer = { userId: null, userName: resolveUserName() };

/** The viewer for a resolved session — one derivation for the page and the
 *  search route, so page 0 and page 2 template `{{user}}` the same way. */
export async function discoverViewerFor(user: { id: string; name?: string | null }): Promise<DiscoverViewer> {
  const store = await listPersonas(user.id);
  const active = store.personas.find((p) => p.id === store.activeId) ?? null;
  return { userId: user.id, userName: resolveUserName(active?.name, user.name) };
}

/** The viewer's live clones keyed by CARD id (dedupe by cardId, never by
 *  lineageId — the clone shares the snapshot but is its own lineage): the
 *  lineage ref the chat link resolves against, and the chat it resumes into. */
export type OwnedClones = ReadonlyMap<string, { ref: string; chatRef: string | null }>;

export interface DiscoverCardInput {
  character: Character;
  entry: CatalogEntry;
}

/**
 * Cards for these characters, in the order given. `clones` decides the Chat
 * pill: the viewer's own chat for a card they already own ("Saved ✓"), else
 * /start (clone-then-chat). Empty for a logged-out viewer.
 */
export async function buildDiscoverCards(
  items: readonly DiscoverCardInput[],
  viewer: DiscoverViewer,
  clones: OwnedClones,
): Promise<DiscoverSearchRow[]> {
  if (items.length === 0) return [];
  const ids = items.map((i) => i.entry.publicId);
  // Paid characters: what each costs right now, and — only when the page holds
  // one and someone is signed in — which of them this viewer has unlocked.
  const now = nowMs();
  const anyPaid = items.some((i) => i.entry.priceMicro !== null);
  const [remixSources, galleryTiles, storyCountMap, unlocked] = await Promise.all([
    // Remix provenance (slice 5b): ONE indexed batch, resolved against the
    // pinned SOURCE VERSION — so a badge names what the remix was actually
    // taken from, and keeps naming it after the original is renamed or
    // tombstoned.
    remixSourcesFor(ids),
    // The cards' carousels (entry point 3a): ONE feed query for the whole set,
    // newest-first, then bucketed per character below. Never one request per
    // card — this is a browse surface.
    listGalleryForCharacters(ids, "new", GALLERY_FEED_FOR_CARDS),
    getCharacterStoryCountMap(),
    anyPaid && viewer.userId ? listUnlockedPublicIds(viewer.userId) : new Set<string>(),
  ]);
  const galleryByCharacter = new Map<string, CardGallery["images"]>();
  const galleryTotals = new Map<string, number>();
  for (const t of galleryTiles) {
    galleryTotals.set(t.characterPublicId, (galleryTotals.get(t.characterPublicId) ?? 0) + 1);
    const bucket = galleryByCharacter.get(t.characterPublicId) ?? [];
    // Only the first few travel to the client — the carousel cycles them; the
    // rest live on the /c/ page.
    if (bucket.length < CARD_GALLERY_WIRE_CAP) {
      bucket.push({ publicId: t.publicId, tileUrl: t.tileUrl, viewUrl: t.viewUrl });
      galleryByCharacter.set(t.characterPublicId, bucket);
    }
  }
  const creators = await attributionUsers([
    ...items.map((i) => i.entry.sourceUserId),
    // An original that has since left the live catalog isn't in the entries
    // above, but its badge still credits its creator (H3: the badge shrinks, it
    // never disappears).
    ...[...remixSources.values()]
      .map((s) => s.sourceUserId)
      .filter((id): id is string => id !== null),
  ]);
  // Creator → the §3.1 chip variants: missing or banned user → "deleted" (a
  // banned creator's profile 404s, so a live named link would dead-end — §5
  // ban = tombstone treatment); no handle yet → legacy display-name-only.
  const attributionFor = (sourceUserId: string): Attribution => {
    const creator = creators.get(sourceUserId);
    if (!creator || creator.banned) return { kind: "deleted" };
    if (!creator.handle) return { kind: "legacy", name: creator.name };
    return { kind: "user", name: creator.name, handle: creator.handle, avatarUrl: creator.avatarUrl };
  };
  /** The H3 badge payload for a card, or `{}` when it isn't a remix (spread, so
   *  an original carries no key at all rather than an explicit undefined). */
  const remixBadgeFor = (publicId: string) => {
    const source = remixSources.get(publicId);
    if (!source) return {};
    const creator = source.sourceUserId ? creators.get(source.sourceUserId) : undefined;
    return {
      remixOf: {
        name: source.name,
        url: source.url,
        handle: creator && !creator.banned ? creator.handle : null,
      },
    };
  };

  return items.map(({ character: c, entry }): DiscoverSearchRow => {
    const owned = clones.get(c.cardId);
    const publicId = entry.publicId;
    // A price shows only to someone who would have to pay it: not the seller,
    // not a buyer, not a holder of a copy (their chat is one tap away). The
    // doors themselves are gated by `canUseCharacter`; this is the display.
    const price =
      owned || entry.sourceUserId === viewer.userId || unlocked.has(publicId)
        ? null
        : effectivePrice(entry, now);
    // /start clones the public character into the viewer's library (or
    // bounces to /login); an owned clone resolves to the viewer's OWN chat; a
    // locked paid character goes to its page with the unlock dialog open.
    const href = owned
      ? owned.chatRef
        ? chatUrl(owned.ref, owned.chatRef)
        : chatUrl(owned.ref)
      : price
        ? characterUnlockUrl(c.id, c.name)
        : startChatUrl(c.id);
    return {
      card: {
        id: c.id,
        name: c.name,
        // The default /api/avatars route is the viewer's OWN library (auth-
        // gated); public cards resolve against the shared, content-addressed
        // bytes, reachable while logged out. Keyed by the snapshot cardId.
        avatarPath: publicAvatarApi(entry.cardId),
        blurb: applyTemplating(c.summary.blurb, c.name, viewer.userName),
        tags: displayTags(c.tags),
        saved: owned !== undefined,
        href,
        // The card's own door — the /c/ page, always canonical.
        characterHref: characterUrl(c.id, c.name),
        gallery: {
          images: galleryByCharacter.get(publicId) ?? [],
          total: galleryTotals.get(publicId) ?? 0,
        },
        attribution: attributionFor(entry.sourceUserId),
        stories: storyCountMap[publicId] ?? 0,
        ...remixBadgeFor(publicId),
        ...(price ? { price } : {}),
      },
      // H3 stacking key — the grid groups a co-ranking family by walking these.
      ...(remixSources.has(publicId) ? { remixOfId: remixSources.get(publicId)?.sourcePublicId } : {}),
    };
  });
}
