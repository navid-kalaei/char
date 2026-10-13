// Discover's search + tag filter, evaluated in Postgres over EVERY live
// published character (server-side-search migration, Prompt 3). The pitfall
// this exists to avoid: a search that runs over whatever the browser received
// for the grid, or over a cached first page. Here `q`, `tag`, `sort` and the
// page are ONE request, the predicate is the catalog's own `liveOnly()`, and
// the count runs over the same predicate as the page — so a character can
// never be in search but not in browse, or vice versa.
//
// Search semantics are `search-terms.ts`'s, unchanged: every term must appear
// as a substring of the row's `search_text` (the card's `characterSearchFields`
// + the creator's @handle, lower-cased at write time — `search-text.ts`),
// case-insensitive, `%`/`_` literal. The pg_trgm GIN over that column serves
// `ILIKE '%term%'` with the query unchanged. A term under 3 characters has no
// trigram and falls back to a scan — of the LIVE set only (the index and the
// predicate are both partial on liveness), which is what bounds it.
//
// The sorts are `DISCOVER_SORTS` (discover-rank.ts) spelled in SQL, one by one
// from `sortComparator`; the rankings they read are the materialised
// `discover_ranking` rows the page's own cached getters write
// (discover-ranking-store.ts). Every ORDER BY ends in the public id, so offset
// paging is stable through a tie.
//
// The studio's community browse runs the same core (`studio-community.ts`,
// Prompt 4) narrowed by `imagesAllowed` (the creator opt-in) and, for its Mine
// chip, `ownerUserId` — both part of the one predicate the page and the count
// share.

import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  notExists,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  characterArchive,
  characterCard,
  characterLineage,
  chat,
  chatArchive,
  chatDeleted,
  chatMessage,
  db,
  discoverRanking,
  publishedCharacter,
  publishedChat,
  reaction,
} from "@/db/index";
import { publicCardToCharacter } from "@/lib/characters/characters";
import { getCards } from "@/lib/characters/character-store";
import { ownedClonesByCard } from "@/lib/characters/library-page";
import { listCatalogByIds, liveOnly } from "@/lib/characters/published-catalog";
import { liveOnly as liveStory } from "@/lib/community/published-chats";
import { tagKey } from "@/lib/community/types";
import { DISCOVER_PRIVACY_MIN_USERS, DISCOVER_SHELF_SIZE } from "@/lib/discover/discover-constants";
import {
  buildDiscoverCards,
  type DiscoverCardInput,
  type DiscoverViewer,
} from "@/lib/discover/discover-cards";
import {
  NEW_VIEW_SIZE,
  VIEW_ENGAGING,
  VIEW_LOVED,
  VIEW_NEW,
  VIEW_STAFF_PICKS,
  VIEW_STORIES,
  VIEW_TRENDING,
  type SortKey,
} from "@/lib/discover/discover-rank";
import {
  RANKING_ENGAGING,
  RANKING_POPULARITY,
  RANKING_TRENDING,
  segmentRankingKind,
} from "@/lib/discover/discover-ranking-store";
import type { DiscoverSearchRow } from "@/lib/discover/discover-search-row";
import { DISCOVER_SEGMENTS } from "@/lib/discover/discover-segments";
import { escapeLike } from "@/lib/search-terms";
import { assertNever } from "@/lib/utils";

/** `?tag=` is clipped here, at the boundary — a tag is a chip label, never a
 *  paragraph. */
export const DISCOVER_TAG_MAX_LEN = 80;

export interface DiscoverSearchArgs {
  /** `searchTerms(q)` — already lower-cased, de-duplicated and capped. */
  terms: readonly string[];
  /** The raw chip label (`?tag=`); normalised with `tagKey` here. */
  tag: string | null;
  sort: SortKey;
  offset: number;
  limit: number;
  /** Only characters whose creator opted into image generation (the studio's
   *  community browse — `allow_image_generation`, studio slice 4). */
  imagesAllowed?: true;
  /** Only characters this user published (the studio's "Mine" chip). */
  ownerUserId?: string;
}

const pc = publishedCharacter;
const cc = characterCard;

/** The card name as the client's `localeCompare` sees it — every sort's
 *  alphabetical tie-break, then the id. */
const nameKey = sql`lower(${cc.card}->>'name')`;

/** A jsonb value when it is a NON-EMPTY array, else NULL — `pickTags`'s "first
 *  non-empty string array" rule, so `coalesce` can walk the candidates. */
const nonEmptyArray = (x: SQL) =>
  sql`CASE WHEN jsonb_typeof(${x}) = 'array' AND jsonb_array_length(${x}) > 0 THEN ${x} END`;

/** The tags a public card SHOWS: the catalog override when set (even empty —
 *  `recordToCharacter` lets a set override win outright), else the card's
 *  `data.tags`, else its top-level `tags`. */
const cardTags = sql`coalesce(${pc.tagsOverride}, ${nonEmptyArray(sql`${cc.card}->'data'->'tags'`)}, ${nonEmptyArray(sql`${cc.card}->'tags'`)}, '[]'::jsonb)`;

/** `hasTagKey` in SQL: some tag's `tagKey` (lower-cased, non-alphanumerics
 *  stripped — `community/types.ts`) equals the asked key. */
const hasCardTag = (key: string) =>
  sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${cardTags}) AS tag(v)
       WHERE regexp_replace(lower(tag.v), '[^a-z0-9]', '', 'g') = ${key})`;

/** Membership in a materialised ranking (the chip form of a shelf). */
const inRanking = (kind: string) =>
  exists(
    db
      .select({ one: sql`1` })
      .from(discoverRanking)
      .where(and(eq(discoverRanking.kind, kind), eq(discoverRanking.publicId, pc.publicId))),
  );

/** Characters with ≥ 1 live published story. */
const hasStories = exists(
  db
    .select({ one: sql`1` })
    .from(publishedChat)
    .where(and(eq(publishedChat.characterPublicId, pc.publicId), liveStory())),
);

/**
 * The curated views as predicates — the page tags cards with these labels as
 * synthetic keywords (`addView`), and the zero state still offers them as
 * chips, so `?tag=Trending` has to narrow to exactly the set the chip did.
 * Keyed by `tagKey(label)` so the chip label and the URL spelling agree.
 */
const VIEW_PREDICATES: Record<string, () => SQL> = {
  [tagKey(VIEW_TRENDING)]: () => inRanking(RANKING_TRENDING),
  [tagKey(VIEW_ENGAGING)]: () => inRanking(RANKING_ENGAGING),
  [tagKey(VIEW_STAFF_PICKS)]: () => isNotNull(pc.featuredAt),
  [tagKey(VIEW_STORIES)]: () => hasStories,
  // Newest first by publish time, the top NEW_VIEW_SIZE (the page's `addView`
  // over `createdAt`, which IS the catalog's `published_at`).
  [tagKey(VIEW_NEW)]: () =>
    inArray(
      pc.publicId,
      db
        .select({ id: pc.publicId })
        .from(pc)
        .where(liveOnly())
        .orderBy(desc(pc.publishedAt), asc(pc.publicId))
        .limit(NEW_VIEW_SIZE),
    ),
  // The most-reacted characters, floored at DISCOVER_PRIVACY_MIN_USERS (the
  // reaction PK is one-per-user, so a count IS a distinct count), top
  // DISCOVER_SHELF_SIZE — the page's `VIEW_LOVED` set, id tie-break included.
  [tagKey(VIEW_LOVED)]: () =>
    inArray(
      pc.publicId,
      db
        .select({ id: reaction.targetId })
        .from(reaction)
        .where(eq(reaction.targetKind, "character"))
        .groupBy(reaction.targetId)
        .having(sql`count(*) >= ${DISCOVER_PRIVACY_MIN_USERS}`)
        .orderBy(sql`count(*) desc`, asc(reaction.targetId))
        .limit(DISCOVER_SHELF_SIZE),
    ),
};

/** `tag ∈ keywords` for one chip: a curated view, a gender segment, or a card
 *  tag — the three keyword sources the page ships a card with. (The card's
 *  personality traits were a fourth; no chip has offered one since the
 *  category row was retired, so they are not a search dimension here.) */
function tagPredicate(tag: string | null): SQL | undefined {
  if (tag === null) return undefined;
  const key = tagKey(tag);
  // An all-punctuation chip normalises to nothing — match nothing, not everything.
  if (!key) return sql`false`;
  const view = VIEW_PREDICATES[key];
  if (view) return view();
  const segment = DISCOVER_SEGMENTS.find((s) => tagKey(s.title) === key);
  if (segment) return inRanking(segmentRankingKind(segment.gender));
  return hasCardTag(key);
}

/** `matchesAllTerms` in SQL: every term, as a literal substring, anywhere in
 *  the stored haystack. Served by the trigram GIN for terms of 3+ characters. */
function matchesTerms(terms: readonly string[]): SQL | undefined {
  if (terms.length === 0) return undefined;
  return and(...terms.map((t) => sql`${pc.searchText} ILIKE ${`%${escapeLike(t)}%`}`));
}

/**
 * The VIEWER's last activity per card: the max message time (else the chat's
 * creation) across their non-archived, non-deleted chats on their own live,
 * unarchived lineages over the card — `getResumeInfoMap`'s `at`, keyed by the
 * shared snapshot the way the page's `ownByCard` does it. One user-scoped
 * aggregate, LEFT-joined; absent = never used.
 */
function viewerLastUsed(userId: string) {
  const lastMessageAt = db
    .select({ at: sql`max(${chatMessage.at})` })
    .from(chatMessage)
    .where(eq(chatMessage.chatId, chat.id));
  return db
    .select({
      cardId: characterLineage.currentCardId,
      at: sql<number>`max(coalesce((${lastMessageAt}), ${chat.createdAt}))`.as("last_used_at"),
    })
    .from(chat)
    .innerJoin(characterLineage, eq(characterLineage.id, chat.lineageId))
    .where(
      and(
        eq(chat.userId, userId),
        eq(characterLineage.userId, userId),
        isNull(characterLineage.deletedAt),
        notExists(
          db
            .select({ one: sql`1` })
            .from(characterArchive)
            .where(and(eq(characterArchive.userId, userId), eq(characterArchive.itemId, characterLineage.id))),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(chatDeleted)
            .where(and(eq(chatDeleted.userId, userId), eq(chatDeleted.itemId, chat.id))),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(chatArchive)
            .where(and(eq(chatArchive.userId, userId), eq(chatArchive.itemId, chat.id))),
        ),
      ),
    )
    .groupBy(characterLineage.currentCardId)
    .as("mine");
}

/** Which rows a search ranges over before any tag or term: live, narrowed to
 *  the creator opt-in and/or one publisher when asked. */
function scope({ imagesAllowed, ownerUserId }: Pick<DiscoverSearchArgs, "imagesAllowed" | "ownerUserId">) {
  return and(
    liveOnly(),
    imagesAllowed ? eq(pc.allowImageGeneration, true) : undefined,
    ownerUserId === undefined ? undefined : eq(pc.sourceUserId, ownerUserId),
  );
}

/**
 * One page of public ids in the asked order, plus the count over the same
 * predicate. The predicate is live-only (∧ opt-in ∧ publisher, when asked) ∧
 * tag ∧ every term; the order is the sort's own keys, then the name, then the
 * id. `limit: 0` is a bare count.
 */
export async function searchPublicCharacterIds(
  { terms, tag, sort, offset, limit, imagesAllowed, ownerUserId }: DiscoverSearchArgs,
  viewerId: string | null,
): Promise<{ ids: string[]; total: number }> {
  const listed = and(scope({ imagesAllowed, ownerUserId }), tagPredicate(tag), matchesTerms(terms));
  // The card join serves the name tie-break and the card-tag predicate; a
  // catalog row whose card is gone would not render anyway (the page skips it).
  const base = () =>
    db.select({ id: pc.publicId }).from(pc).innerJoin(cc, eq(cc.cardId, pc.cardId));
  const tail = [nameKey, asc(pc.publicId)];
  let rows: Promise<{ id: string }[]>;
  switch (sort) {
    case "recommended": {
      // `compareRecommended`: trending position (absent → last), then lifetime
      // popularity, then name. Score is "higher is better" for both kinds.
      const trending = alias(discoverRanking, "trending");
      const popularity = alias(discoverRanking, "popularity");
      rows = base()
        .leftJoin(trending, and(eq(trending.kind, RANKING_TRENDING), eq(trending.publicId, pc.publicId)))
        .leftJoin(popularity, and(eq(popularity.kind, RANKING_POPULARITY), eq(popularity.publicId, pc.publicId)))
        .where(listed)
        .orderBy(sql`${trending.score} desc nulls last`, sql`${popularity.score} desc nulls last`, ...tail)
        .limit(limit)
        .offset(offset);
      break;
    }
    case "loved": {
      // Community reactions on the character; the reaction PK is one-per-user.
      const rx = db
        .select({ targetId: reaction.targetId, n: count().as("n") })
        .from(reaction)
        .where(eq(reaction.targetKind, "character"))
        .groupBy(reaction.targetId)
        .as("rx");
      rows = base()
        .leftJoin(rx, eq(rx.targetId, pc.publicId))
        .where(listed)
        .orderBy(sql`coalesce(${rx.n}, 0) desc`, ...tail)
        .limit(limit)
        .offset(offset);
      break;
    }
    case "popular": {
      const popularity = alias(discoverRanking, "popularity");
      rows = base()
        .leftJoin(popularity, and(eq(popularity.kind, RANKING_POPULARITY), eq(popularity.publicId, pc.publicId)))
        .where(listed)
        .orderBy(sql`coalesce(${popularity.score}, 0) desc`, ...tail)
        .limit(limit)
        .offset(offset);
      break;
    }
    case "chats":
      rows = base()
        .where(listed)
        .orderBy(desc(pc.chatStartedCount), ...tail)
        .limit(limit)
        .offset(offset);
      break;
    case "recent": {
      // Characters the viewer has used float up (most-recent first); the rest —
      // and everything, for a logged-out viewer — fall back to alphabetical.
      if (viewerId === null) {
        rows = base().where(listed).orderBy(...tail).limit(limit).offset(offset);
        break;
      }
      const mine = viewerLastUsed(viewerId);
      rows = base()
        .leftJoin(mine, eq(mine.cardId, pc.cardId))
        .where(listed)
        .orderBy(sql`coalesce(${mine.at}, 0) desc`, ...tail)
        .limit(limit)
        .offset(offset);
      break;
    }
    case "newest":
      rows = base()
        .where(listed)
        .orderBy(desc(pc.publishedAt), ...tail)
        .limit(limit)
        .offset(offset);
      break;
    case "az":
      rows = base().where(listed).orderBy(...tail).limit(limit).offset(offset);
      break;
    default:
      return assertNever(sort);
  }
  const [page, totals] = await Promise.all([
    rows,
    // Same join and predicate as the page, so "N results" is the real count.
    db.select({ n: count() }).from(pc).innerJoin(cc, eq(cc.cardId, pc.cardId)).where(listed),
  ]);
  return { ids: page.map((r) => r.id), total: totals[0]?.n ?? 0 };
}

const tagListSchema = z.array(z.string());

/**
 * The tags (`cardTags`, what a card shows) of the top `limit` characters by
 * lifetime popularity under `scope` — a bounded, top-ranked slice for a tag
 * chip row to count over (the studio's community modal), never one page of a
 * search. The id breaks popularity ties so the slice is deterministic.
 */
export async function topRankedCardTags(
  args: Pick<DiscoverSearchArgs, "imagesAllowed" | "ownerUserId">,
  limit: number,
): Promise<string[][]> {
  const popularity = alias(discoverRanking, "popularity");
  const rows = await db
    .select({ tags: sql<unknown>`${cardTags}` })
    .from(pc)
    .innerJoin(cc, eq(cc.cardId, pc.cardId))
    .leftJoin(popularity, and(eq(popularity.kind, RANKING_POPULARITY), eq(popularity.publicId, pc.publicId)))
    .where(scope(args))
    .orderBy(sql`coalesce(${popularity.score}, 0) desc`, asc(pc.publicId))
    .limit(limit);
  // Stored jsonb (rule 4): a malformed tag list counts as none.
  return rows.map((r) => tagListSchema.safeParse(r.tags).data ?? []);
}

/**
 * One page of Discover search results as wire rows: the ids from
 * `searchPublicCharacterIds`, resolved to cards through the same builder the
 * page uses. The per-viewer bits (saved, resume link) come from the viewer's
 * live clones of exactly this page's cards.
 */
export async function searchPublicCharacters(
  args: DiscoverSearchArgs,
  viewer: DiscoverViewer,
): Promise<{ items: DiscoverSearchRow[]; total: number }> {
  const { ids, total } = await searchPublicCharacterIds(args, viewer.userId);
  if (ids.length === 0) return { items: [], total };
  const entries = await listCatalogByIds(ids);
  const entryById = new Map(entries.map((e) => [e.publicId, e]));
  const cards = await getCards(entries.map((e) => e.cardId));
  // Back in SQL order. A row that stopped being live between the two reads, or
  // whose card no longer parses, is skipped (never a broken tile) — the count
  // is off by one for that window, which is the honest answer.
  const items = ids.flatMap((id): DiscoverCardInput[] => {
    const entry = entryById.get(id);
    const rec = entry && cards.get(entry.cardId);
    const character = rec && publicCardToCharacter(rec, entry);
    return entry && character ? [{ character, entry }] : [];
  });
  const clones =
    viewer.userId === null
      ? new Map()
      : await ownedClonesByCard(
          viewer.userId,
          items.map((i) => i.entry.cardId),
        );
  return { items: await buildDiscoverCards(items, viewer, clones), total };
}
