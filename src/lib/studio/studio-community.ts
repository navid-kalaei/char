// The studio's community browse (studio slice 4) on Discover's search core
// (server-side-search migration, Prompt 4). The set it ranges over is every
// LIVE published character whose creator opted into image generation — the
// platform's opted-in catalog, which grows with it — so nothing here loads it
// whole: the query, the chip (all / mine / tag) and the page are ONE request to
// `searchPublicCharacterIds` with `imagesAllowed`, and the counts run over the
// same predicate as the page.
//
// Deliberately NOT behind `unstable_cache`: a creator's opt-out and a
// moderation tombstone must leave the studio on the next request, not a
// revalidate window later. Only the popularity numbers are cached — stale
// popularity reorders, it never reveals.

import { inArray } from "drizzle-orm";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { publicAvatarApi } from "@/lib/api-urls";
import { publicCardToCharacter } from "@/lib/characters/characters";
import { getCards } from "@/lib/characters/character-store";
import { listCatalogByIds } from "@/lib/characters/published-catalog";
import { effectivePrice } from "@/lib/community/character-pricing";
import { listUnlockedPublicIds } from "@/lib/community/character-unlocks";
import { nowMs } from "@/lib/now";
import { popularTags } from "@/lib/community/tags";
import { tagKey } from "@/lib/community/types";
import { getCharacterPopularityMap } from "@/lib/discover/discover-popularity";
import { searchPublicCharacterIds, topRankedCardTags } from "@/lib/discover/discover-search";
import type {
  StudioCommunityCharacter,
  StudioCommunityChip,
  StudioCommunityPage,
  StudioCommunitySort,
} from "@/lib/studio/studio-schema";

/** How many community rows the studio pages render with (the home grid shows
 *  11 of them, the in-room picker's section 5, the home finder's list until
 *  its first page arrives); everything past them is a request. */
export const STUDIO_COMMUNITY_HOME_ROWS = 24;
/** The browse modal's popular-tag chips. */
const TAG_CHIP_LIMIT = 6;
/** The tag chips are counted over this many top-ranked opted-in characters —
 *  a bounded slice, never the page the viewer happens to hold. */
const TAG_SAMPLE_SIZE = 200;

export interface StudioCommunityQuery {
  /** `searchTerms(q)` — lower-cased, de-duplicated, capped. */
  terms: readonly string[];
  chip: StudioCommunityChip;
  sort: StudioCommunitySort;
  offset: number;
  limit: number;
}

/** A wire chip, normalised the way `hasTagKey` compares (`tagKey`), or null
 *  when it is not one. A tag that normalises to nothing is no chip. */
export function parseStudioCommunityChip(raw: string): StudioCommunityChip | null {
  if (raw === "all" || raw === "mine") return raw;
  if (!raw.startsWith("tag:")) return null;
  const key = tagKey(raw.slice("tag:".length));
  return key ? `tag:${key}` : null;
}

/** Rows for one page of ids, back in SQL order. A row that stopped being live
 *  between the two reads, or whose card no longer parses, is skipped. */
async function studioCommunityRows(
  ids: readonly string[],
  viewerId: string,
  popularity: Record<string, number>,
): Promise<StudioCommunityCharacter[]> {
  if (ids.length === 0) return [];
  const entries = await listCatalogByIds(ids);
  const creatorIds = [...new Set(entries.map((e) => e.sourceUserId))];
  const now = nowMs();
  const [unlocked, cards, handleRows] = await Promise.all([
    // Only when the page holds a paid character: which of them are this viewer's.
    entries.some((e) => e.priceMicro !== null) ? listUnlockedPublicIds(viewerId) : new Set<string>(),
    getCards(entries.map((e) => e.cardId)),
    // Creator attribution ("@handle · likes") — the identity /c/[id] shows.
    creatorIds.length > 0
      ? db.select({ id: user.id, handle: user.handle }).from(user).where(inArray(user.id, creatorIds))
      : Promise.resolve([]),
  ]);
  const entryById = new Map(entries.map((e) => [e.publicId, e]));
  const handleByUser = new Map(handleRows.map((r) => [r.id, r.handle]));
  return ids.flatMap((id): StudioCommunityCharacter[] => {
    const entry = entryById.get(id);
    const rec = entry && cards.get(entry.cardId);
    const ch = rec && publicCardToCharacter(rec, entry);
    if (!entry || !ch) return [];
    return [
      {
        publicId: entry.publicId,
        name: ch.name,
        avatarPath: publicAvatarApi(entry.cardId),
        tags: ch.tags,
        popularity: popularity[entry.publicId] ?? 0,
        chatStarted: entry.chatStartedCount,
        isMine: entry.sourceUserId === viewerId,
        creatorHandle: handleByUser.get(entry.sourceUserId) ?? null,
        // Shown only to someone who would have to pay: picking the tile then
        // lands on the unlock dialog (the clone door answers 402).
        price:
          entry.sourceUserId === viewerId || unlocked.has(entry.publicId) ? null : effectivePrice(entry, now),
      },
    ];
  });
}

/** The modal's chip row: the viewer's own opted-in count and the popular tags
 *  — neither depends on the query or the chip. */
async function studioCommunityFacets(viewerId: string) {
  const [mine, sample] = await Promise.all([
    searchPublicCharacterIds(
      { terms: [], tag: null, sort: "az", offset: 0, limit: 0, imagesAllowed: true, ownerUserId: viewerId },
      viewerId,
    ),
    topRankedCardTags({ imagesAllowed: true }, TAG_SAMPLE_SIZE),
  ]);
  return {
    mineCount: mine.total,
    tags: popularTags(sample.map((tags) => ({ tags })), TAG_CHIP_LIMIT),
  };
}

/**
 * One page of the opted-in community, searched, filtered and ranked in SQL.
 * `facets` adds the chip row's counts (page 0 of the browse modal).
 */
export async function studioCommunityPage(
  viewerId: string,
  { terms, chip, sort, offset, limit }: StudioCommunityQuery,
  { facets = false }: { facets?: boolean } = {},
): Promise<StudioCommunityPage> {
  // The popularity map is the meta line's number AND, as a side effect of its
  // cached getter, the materialised ranking the "popular" sort reads
  // (`persistRanking`) — resolved first, so a replica that has not rendered
  // Discover yet still sorts by it.
  const popularity = await getCharacterPopularityMap();
  const [{ ids, total }, head] = await Promise.all([
    searchPublicCharacterIds(
      {
        terms,
        tag: chip.startsWith("tag:") ? chip.slice("tag:".length) : null,
        sort,
        offset,
        limit,
        imagesAllowed: true,
        ...(chip === "mine" ? { ownerUserId: viewerId } : {}),
      },
      viewerId,
    ),
    facets ? studioCommunityFacets(viewerId) : null,
  ]);
  const items = await studioCommunityRows(ids, viewerId, popularity);
  return head ? { items, total, ...head } : { items, total };
}
