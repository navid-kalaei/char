import Link from "next/link";
import { cookies } from "next/headers";
import { MS_PER_DAY, nowMs } from "@/lib/now";
import { Plus } from "lucide-react";
import { getSession } from "@/lib/auth/current-user";
import { CONSENT_COOKIE } from "@/lib/auth/consent";
import { listCharacters, NO_DESCRIPTION, type Character } from "@/lib/characters/characters";
import { listPublicCharacters } from "@/lib/characters/public-library";
import { listCatalog } from "@/lib/characters/published-catalog";
import { attributionUsers } from "@/lib/community/profiles";
import { remixSourcesFor } from "@/lib/community/remix";
import { displayTags, popularTags } from "@/lib/community/tags";
import { tagKey } from "@/lib/community/types";
import { characterUrl, startChatUrl, startUrl } from "@/lib/community/urls";
import { listGalleryForCharacters } from "@/lib/community/gallery";
import { favoritedTargetIds } from "@/lib/community/favorites";
import { type Attribution } from "@/components/community/attribution-chip";
import {
  DISCOVER_SEGMENTS,
  getAllSegmentRankings,
} from "@/lib/discover/discover-segments";
import { getTrendingRanking } from "@/lib/discover/discover-trending";
import { getEngagingRanking } from "@/lib/discover/discover-engaging";
import { getCharacterPopularityMap } from "@/lib/discover/discover-popularity";
import { getCharacterReactionMap } from "@/lib/discover/discover-reactions";
import { getCharacterStoryCountMap } from "@/lib/discover/discover-stories";
import { DISCOVER_PRIVACY_MIN_USERS, DISCOVER_SHELF_SIZE } from "@/lib/discover/discover-constants";
import {
  DISCOVER_VIEWS,
  NEW_VIEW_SIZE,
  parseDiscoverSort,
  VIEW_ENGAGING,
  VIEW_LOVED,
  VIEW_NEW,
  VIEW_STAFF_PICKS,
  VIEW_STORIES,
  VIEW_TRENDING,
} from "@/lib/discover/discover-rank";
import { listPersonas } from "@/lib/personas/personas";
import { getResumeInfoMap } from "@/lib/chat/chats";
import { CHARACTERS_PATH, IDEA_NEW_PATH, chatUrl, studioUrl } from "@/lib/app-urls";
import { applyTemplating } from "@/lib/prompts/templating";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { Button } from "@/components/ui/button";
import { PublicShell } from "@/components/public-shell";
import { DiscordShowcase } from "@/components/discord-showcase";
import { type DiscoverCardData } from "@/components/discover/discover-card";
import {
  DiscoverResumeRow,
  type ResumeCardData,
} from "@/components/discover/discover-resume-row";
import {
  DiscoverBrowser,
  type DiscoverBrowserItem,
} from "@/components/discover/discover-browser";

export const dynamic = "force-dynamic";

// A public character paired with its display card. We keep the full Character
// (tags / favorite / createdAt) for view membership, and the pre-resolved card
// data for rendering — built once, reused across the spotlight and the grid.
interface DiscoverItem {
  character: Character;
  card: DiscoverCardData;
}

/** How many "Jump back in" cards lead the page (4 across on desktop, the rest
 *  a swipe away on mobile). The full list lives on /chats. */
const RESUME_CAP = 4;

// The tag stoplist + display filter moved to @/lib/community/tags in slice 6c:
// /t/[tag] has to agree with Discover about which tags are real doorways.

/** Marked NSFW via the reserved `nsfw` tag (any casing). */
const isNsfw = (c: Character) => c.tags.some((t) => tagKey(t) === "nsfw");

const MAX_SUGGESTIONS = 8;

/** How much of the gallery feed one Discover render reads. The grid shows the
 *  live catalog, and every card wants a handful of shots — one capped feed
 *  query beats N per-character reads by the whole width of the grid. */
const GALLERY_FEED_FOR_CARDS = 600;
/** How many shots per character actually cross to the client: the carousel
 *  cycles them and the peek shows two rows of four. */
const CARD_GALLERY_WIRE_CAP = 8;

/** The most-used (non-stoplisted) tags, as one-tap filter chips. */
const buildPopularTags = (items: DiscoverItem[]): string[] =>
  popularTags(items.map((i) => i.character), MAX_SUGGESTIONS);

// `/` is Discover: the shared public library as ONE ranked grid. The page is
// inverted relative to a shelf-per-theme layout — "Jump back in" leads for a
// returning viewer, a sticky toolbar carries search + sort + the curated views
// as chips, and everything below is a single grid led by today's spotlight
// tile. Filtering happens in place; nothing navigates. For signed-in viewers,
// cards they already own are marked "Saved ✓" and link to their existing chat;
// everything else opens via /start (clone-then-chat). Their own characters live
// on /characters.
export default async function Home(
  props: {
    searchParams: Promise<{
      tag?: string | string[];
      q?: string | string[];
      sort?: string | string[];
    }>;
  }
) {
  const searchParams = await props.searchParams;
  // A shared/refreshed link can carry a filter (?tag=, ?q=) AND an order
  // (?sort=) so the page renders already filtered and already sorted; the client
  // browser keeps all three in sync from there. Parsing `sort` HERE, not just in
  // the client, is what stops a deep-linked order from flashing the default
  // ranking through the SSR pass before hydration re-sorts it.
  const firstParam = (v: string | string[] | undefined) =>
    (Array.isArray(v) ? v[0] : v)?.trim() || "";
  const initialTag = firstParam(searchParams.tag) || null;
  const initialQuery = firstParam(searchParams.q);
  const initialSort = parseDiscoverSort(firstParam(searchParams.sort));

  // `/` is public: the (app) layout's auth gate doesn't apply here, so resolve
  // the session ourselves and treat "logged out" as a first-class state.
  const session = await getSession();
  const user = session?.user ?? null;
  // The /onboarding demographics gate runs in this group's layout
  // ((public)/layout.tsx) so it emits a clean HTTP 307 instead of a meta-refresh.
  const userId = user?.id ?? null;

  // Public characters show for everyone; ownership/resume/persona context is
  // per-user and only fetched when signed in.
  const [
    publicCharacters,
    own,
    personaStore,
    resumeInfo,
    discordOnline,
    segmentRankings,
    trendingRanking,
    engagingRanking,
    popularityMap,
    reactionMap,
    storyCountMap,
    catalogEntries,
  ] = await Promise.all([
    listPublicCharacters(),
    userId ? listCharacters(userId) : Promise.resolve<Character[]>([]),
    userId ? listPersonas(userId) : Promise.resolve(null),
    userId
      ? getResumeInfoMap(userId)
      : Promise.resolve<Awaited<ReturnType<typeof getResumeInfoMap>>>(new Map()),
    getDiscordOnlineCount(),
    getAllSegmentRankings(),
    getTrendingRanking(),
    getEngagingRanking(),
    getCharacterPopularityMap(),
    getCharacterReactionMap(),
    getCharacterStoryCountMap(),
    // Creator attribution rides OUTSIDE the cached public-characters payload:
    // a per-request live-rows scan (small, indexed) + a PK batch lookup below,
    // so a display-name edit shows immediately instead of going stale for
    // DISCOVER_REVALIDATE_SEC inside the unstable_cache blob.
    listCatalog(),
  ]);

  // publicId → creator, mapped through the §3.1 chip variants: missing or
  // banned user → "deleted" (a banned creator's profile 404s, so a live named
  // link would dead-end — §5 ban = tombstone treatment); no handle yet →
  // legacy display-name-only.
  const sourceUserByPublicId = new Map(catalogEntries.map((e) => [e.publicId, e.sourceUserId]));
  // Remix provenance for the whole live catalog (slice 5b): ONE indexed batch,
  // resolved against the pinned SOURCE VERSION — so a badge names what the remix
  // was actually taken from, and keeps naming it after the original is renamed
  // or tombstoned.
  const remixSources = await remixSourcesFor(catalogEntries.map((e) => e.publicId));
  // The cards' carousels + the gallery peek (entry points 3a/3b): ONE feed query
  // for the whole grid, newest-first, then bucketed per character below. Never
  // one request per card — this is a browse page.
  const catalogIds = catalogEntries.map((e) => e.publicId);
  const [galleryTiles, favoritedIds] = await Promise.all([
    listGalleryForCharacters(catalogIds, "new", GALLERY_FEED_FOR_CARDS),
    favoritedTargetIds(userId, "character", catalogIds),
  ]);
  const galleryByCharacter = new Map<string, { publicId: string; url: string }[]>();
  const galleryTotals = new Map<string, number>();
  for (const t of galleryTiles) {
    galleryTotals.set(t.characterPublicId, (galleryTotals.get(t.characterPublicId) ?? 0) + 1);
    const bucket = galleryByCharacter.get(t.characterPublicId) ?? [];
    // Only the first few travel to the client — the carousel cycles them and the
    // peek shows two rows; the rest live on the /c/ page.
    if (bucket.length < CARD_GALLERY_WIRE_CAP) {
      bucket.push({ publicId: t.publicId, url: t.url });
      galleryByCharacter.set(t.characterPublicId, bucket);
    }
  }
  const creators = await attributionUsers([
    ...catalogEntries.map((e) => e.sourceUserId),
    // An original that has since left the live catalog isn't in the entries
    // above, but its badge still credits its creator (H3: the badge shrinks, it
    // never disappears).
    ...[...remixSources.values()]
      .map((s) => s.sourceUserId)
      .filter((id): id is string => id !== null),
  ]);
  const attributionFor = (publicId: string): Attribution | null => {
    const sourceUserId = sourceUserByPublicId.get(publicId);
    // Not in the live catalog (stale cache entry right after an unpublish) —
    // render no chip rather than guessing.
    if (!sourceUserId) return null;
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

  const activePersona =
    personaStore?.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = activePersona?.name ?? user?.name ?? "User";

  // A user "has" a public character when they own a lineage over the SAME
  // immutable snapshot — the clone shares the cardId, but it's a DIFFERENT
  // lineage (identity is per-user, §3.1). So dedupe by cardId, never by lineageId,
  // and resolve chat links against the viewer's OWN lineage (the clone).
  const ownByCard = new Map(
    own.filter((c) => !c.archived).map((c) => [c.cardId, c])
  );

  const items: DiscoverItem[] = publicCharacters.map((c) => {
    const ownedClone = ownByCard.get(c.cardId);
    const saved = ownedClone != null;
    let href: string;
    if (ownedClone) {
      const ownedRef = ownedClone.id;
      const resumeRef = resumeInfo.get(ownedRef)?.chatRef ?? null;
      href = resumeRef ? chatUrl(ownedRef, resumeRef) : chatUrl(ownedRef);
    } else {
      // /start clones the public character (by its lineage id) into the viewer's
      // library (or bounces to /login).
      href = startChatUrl(c.id);
    }
    return {
      character: c,
      card: {
        id: c.id,
        name: c.name,
        avatarPath: c.avatarPath,
        blurb: applyTemplating(c.summary.blurb, c.name, userName),
        traits: c.summary.traits,
        tags: displayTags(c.tags),
        saved,
        href,
        // The name's own door (5a) — the /c/ page, always canonical.
        characterHref: characterUrl(c.id, c.name),
        gallery: {
          images: galleryByCharacter.get(c.id) ?? [],
          total: galleryTotals.get(c.id) ?? 0,
        },
        // ✨ Generate images: straight to the studio when the viewer already
        // owns a clone, otherwise the clone-then-studio entry, which re-runs
        // every gate /start owns (auth, 18+, onboarding).
        generateHref: ownedClone
          ? studioUrl(ownedClone.id)
          : startUrl(c.id, { to: "images" }),
        favorited: favoritedIds.has(c.id),
        attribution: attributionFor(c.id),
        stories: storyCountMap[c.id] ?? 0,
        ...remixBadgeFor(c.id),
      },
    };
  });

  // Alphabetical is the stable baseline order for the catalog; the client
  // browser re-sorts it (Recommended by default).
  const byName = [...items].sort((a, b) =>
    a.character.name.localeCompare(b.character.name)
  );

  // The spotlight is server-rendered into the SSR payload and can't react to
  // the client-side age toggle, so it's picked from the SFW set only.
  const sfwItems = items.filter((i) => !isNsfw(i.character));
  const sfwByName = byName.filter((i) => !isNsfw(i.character));

  // Curation = `featured_at` on the catalog row (decision 10's editorial layer),
  // NOT the card-level `favorite` flag it replaces. `favorite` arrives inside
  // imported cards' `extensions.fav` and has no toggle anywhere, so it made
  // "Staff picks" mean "whatever the import happened to carry" — untenable now
  // that anyone can publish. An instance sees Staff picks empty until an admin
  // features something, which is the honest state.
  const featuredIds = new Set(
    catalogEntries.filter((e) => e.featuredAt !== null).map((e) => e.publicId),
  );

  // Today's spotlight: rotate daily so the top feels alive without flickering
  // within a day. Prefer featured picks (the curated best); fall back to the
  // whole catalog. Sort the pool by id so the daily index is deterministic.
  const featured = sfwItems.filter((i) => featuredIds.has(i.character.id));
  const spotlightPool = (featured.length ? featured : sfwItems)
    .slice()
    .sort((a, b) => a.character.id.localeCompare(b.character.id));
  const spotlightItem = spotlightPool.length
    ? spotlightPool[Math.floor(nowMs() / MS_PER_DAY) % spotlightPool.length]
    : null;
  if (spotlightItem && !spotlightItem.card.blurb) {
    // The spotlight tile is the page's editorial moment — a bare name on a big
    // cell reads as broken, so fall back to the short description (but never to
    // the "No description provided." placeholder).
    spotlightItem.card.blurb =
      spotlightItem.character.shortDescription === NO_DESCRIPTION
        ? ""
        : applyTemplating(
            spotlightItem.character.shortDescription,
            spotlightItem.character.name,
            userName
          );
  }
  const spotlightId = spotlightItem?.card.id ?? null;

  // NSFW payload gate for Discover. Char is an 18+-only platform (accounts are
  // adult by invariant), so the only condition is the per-visit consent cookie
  // the ConsentGate modal sets: until it's accepted this session, NSFW cards
  // are dropped from the payload entirely — hasNsfw goes false in the browser,
  // no After Dark affordance can render, and the SSR HTML under the blocking
  // consent overlay stays SFW. One rule for logged-in and logged-out alike.
  const consented = (await cookies()).get(CONSENT_COOKIE)?.value === "1";
  const hideNsfw = !consented;
  const browserSource = hideNsfw ? byName.filter((i) => !isNsfw(i.character)) : byName;

  // Gender-segment membership → synthetic search keywords. A character ranked
  // into a segment gets that segment's title (lowercased) as an extra keyword,
  // so the catalog filter chip "Loved by the girls" narrows to exactly that set.
  const segmentTokensById = new Map<string, string[]>();
  for (const seg of DISCOVER_SEGMENTS) {
    const token = seg.title.toLowerCase();
    for (const id of segmentRankings[seg.gender] ?? []) {
      const arr = segmentTokensById.get(id) ?? [];
      arr.push(token);
      segmentTokensById.set(id, arr);
    }
  }

  // The curated views (Trending / New / Most loved / Staff picks / Where the
  // hours go) are chips over the one grid, not shelves above it — so membership
  // ships the same way segment membership does: as a synthetic keyword on the
  // card. Every set below is keyed by the catalog PUBLIC id: the usage rankings
  // now group by it (discover-usage.ts fans usage in across a character's
  // versions), and reactions/curation are public-id-native.
  const viewTokensById = new Map<string, string[]>();
  const addView = (publicIds: Iterable<string>, label: string) => {
    const token = label.toLowerCase();
    for (const id of publicIds) {
      const arr = viewTokensById.get(id) ?? [];
      arr.push(token);
      viewTokensById.set(id, arr);
    }
  };
  addView(trendingRanking, VIEW_TRENDING);
  addView(engagingRanking, VIEW_ENGAGING);
  addView(featuredIds, VIEW_STAFF_PICKS);
  // Characters with at least one live published story. No floor: story counts
  // are public content (`/c/[id]` shows the true total), not usage telemetry.
  addView(Object.keys(storyCountMap), VIEW_STORIES);
  addView(
    // The most-reacted characters. Floored at DISCOVER_PRIVACY_MIN_USERS — the
    // same k-anonymity/quality floor the usage rankings use, and it applies just
    // as well here (the reaction PK is one-per-user, so a count IS a distinct
    // count): two hearts is not "most loved", it's two friends.
    Object.entries(reactionMap)
      .filter(([, n]) => n >= DISCOVER_PRIVACY_MIN_USERS)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, DISCOVER_SHELF_SIZE)
      .map(([id]) => id),
    VIEW_LOVED
  );
  addView(
    // Newest first, by creation time. Cards with no known createdAt are dropped
    // rather than sorted to the bottom as "old".
    items
      .filter((i) => i.character.createdAt > 0)
      .sort((a, b) => b.character.createdAt - a.character.createdAt)
      .slice(0, NEW_VIEW_SIZE)
      .map((i) => i.character.id),
    VIEW_NEW
  );

  // Trending order doubles as the lead signal of the "Recommended" sort.
  const trendingRankById = new Map(trendingRanking.map((id, i) => [id, i]));
  const chatStartedById = new Map(catalogEntries.map((e) => [e.publicId, e.chatStartedCount]));

  // The full catalog handed to the client browser for live search / filter /
  // sort. keywords (traits + tags + segment + view tokens) power both chip
  // filtering and free-text match. Built off byName so the pre-sort baseline is
  // alphabetical.
  const browserItems: DiscoverBrowserItem[] = browserSource.map((item) => {
    // ONE key for every global signal: the catalog public id. (Before slice 5a's
    // version table these were keyed by the snapshot cardId, which meant a
    // character lost its whole standing the moment its creator published an
    // update — see discover-usage.ts.)
    const publicId = item.character.id;
    const trendingRank = trendingRankById.get(publicId);
    return {
      card: item.card,
      keywords: [
        ...new Set(
          [
            ...item.character.summary.traits,
            ...item.character.tags,
            ...(segmentTokensById.get(publicId) ?? []),
            ...(viewTokensById.get(publicId) ?? []),
          ].map((t) => t.toLowerCase())
        ),
      ],
      createdAt: item.character.createdAt,
      // The viewer's recent-use is the one PER-USER signal, so it stays keyed by
      // their OWN lineage (the clone), resolved through the shared snapshot.
      lastUsedAt: resumeInfo.get(ownByCard.get(item.character.cardId)?.id ?? "")?.at ?? 0,
      popularity: popularityMap[publicId] ?? 0,
      reactions: reactionMap[publicId] ?? 0,
      chatStarted: chatStartedById.get(publicId) ?? 0,
      ...(trendingRank === undefined ? {} : { trendingRank }),
      // H3 stacking key — the grid groups a co-ranking family by walking these.
      ...(remixSources.has(publicId)
        ? { remixOfId: remixSources.get(publicId)?.sourcePublicId }
        : {}),
      nsfw: isNsfw(item.character),
    };
  });

  // Chips are only rendered when they'd actually match something — a chip that
  // yields an empty grid is the "empty section" problem in a new costume. So
  // every candidate is checked against the keywords that really shipped.
  const shippedKeywords = new Set(browserItems.flatMap((i) => i.keywords));
  const present = (label: string) => shippedKeywords.has(label.toLowerCase());

  // Segment chips are offered to everyone (a viewer who isn't in a segment can
  // still browse it), with the viewer's own segment leading.
  const viewerGender = user?.gender ?? null;
  const segmentSuggestions = DISCOVER_SEGMENTS.filter((s) => present(s.title))
    .sort((a, b) => Number(b.gender === viewerGender) - Number(a.gender === viewerGender))
    .map((s) => s.title);

  const suggestions = [
    ...DISCOVER_VIEWS.filter(present),
    ...segmentSuggestions,
    // Popular tags stay SFW-only: the After Dark chip is the one doorway to the
    // explicit set, so the default chip row never advertises it by tag.
    ...buildPopularTags(sfwByName),
  ];

  // "Jump back in": the viewer's live conversations, newest first — the row that
  // leads the page for a returning user. Only real conversations (a user turn)
  // qualify; a character they merely opened isn't something to resume.
  const resumeCards: ResumeCardData[] = own
    .filter((c) => !c.archived && resumeInfo.get(c.id)?.started)
    .sort((a, b) => (resumeInfo.get(b.id)?.at ?? 0) - (resumeInfo.get(a.id)?.at ?? 0))
    .slice(0, RESUME_CAP)
    .map((c) => {
      const info = resumeInfo.get(c.id);
      return {
        id: c.id,
        name: c.name,
        avatarPath: c.avatarPath,
        href: chatUrl(c.id, info?.chatRef ?? ""),
        snippet: applyTemplating(info?.snippet ?? "", c.name, userName),
      };
    });

  const body = (
    // Wider than the global `container` (1400px): Discover is a browsing grid,
    // so it uses the list-page ceiling (110rem) and keeps the container's exact
    // padding scale — the sticky toolbar's -mx-4/lg:-mx-8 bleed depends on it.
    <main
      className={`mx-auto w-full max-w-[110rem] space-y-6 px-4 pb-6 lg:px-8 ${
        // Signed in, the "Discover" header row fills the top; logged out that row
        // is gone, so drop the top padding — the sticky toolbar sits right under
        // the public bar instead of floating below dead air.
        userId ? "pt-6" : "pt-2"
      }`}
    >
      {/* Page header. The top nav bar is gone, so the page owns its own title —
          and "Create character" is a page action now, not a nav item. Logged
          out, PublicHeader already owns the top bar, so the "Discover" title +
          action row is dropped entirely (a second row below the bar reads as a
          double nav and just wastes vertical space). */}
      {userId && (
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold -tracking-[0.02em]">Discover</h1>
            <p className="mt-0.5 text-[13.5px] text-muted-foreground">
              Pick a character to start chatting.
            </p>
          </div>
          <Link href={IDEA_NEW_PATH} className="shrink-0">
            <Button>
              <Plus className="mr-1.5 h-3.5 w-3.5" strokeWidth={2.4} />
              Create character
            </Button>
          </Link>
        </div>
      )}

      {items.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
            <p className="mb-4 text-muted-foreground">
              No public characters are available yet. Check back soon.
            </p>
            {userId ? (
              <div className="flex items-center justify-center gap-3">
                <Link href={CHARACTERS_PATH}>
                  <Button>Go to my characters</Button>
                </Link>
                <Link href={IDEA_NEW_PATH}>
                  <Button variant="outline">+ Create a character</Button>
                </Link>
              </div>
            ) : (
              <div className="flex items-center justify-center gap-3">
                <Link href="/signup">
                  <Button>Create an account</Button>
                </Link>
                <Link href="/login">
                  <Button variant="outline">Sign in</Button>
                </Link>
              </div>
            )}
          </div>
        ) : (
          <DiscoverBrowser
            items={browserItems}
            suggestions={suggestions}
            initialTag={initialTag}
            initialQuery={initialQuery}
            initialSort={initialSort}
            spotlightId={spotlightId}
            // key: server-created JSX crossing the client boundary reconciles as
            // a list child in DiscoverBrowser — keyless, React warns.
            resumeRow={<DiscoverResumeRow key="resume-row" items={resumeCards} />}
          />
        )}

      {/* Community proof lands BELOW the grid — it's a footer note, never the
          thing standing between a visitor and the characters. */}
      <DiscordShowcase onlineCount={discordOnline} />
    </main>
  );

  // The dual-state shell (AppNav for signed-in, PublicHeader for logged-out)
  // is PublicShell — one definition shared with every public community page.
  return <PublicShell>{body}</PublicShell>;
}
