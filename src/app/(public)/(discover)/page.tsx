import Link from "next/link";
import { MS_PER_DAY, displayNowMs } from "@/lib/now";
import { Plus } from "lucide-react";
import { getSession } from "@/lib/auth/current-user";
import { listCharacters, NO_DESCRIPTION, type Character } from "@/lib/characters/characters";
import { listPublicCharacters } from "@/lib/characters/public-library";
import { listCatalog } from "@/lib/characters/published-catalog";
import { popularTags } from "@/lib/community/tags";
import {
  GUEST_VIEWER,
  buildDiscoverCards,
  discoverViewerFor,
  type OwnedClones,
} from "@/lib/discover/discover-cards";
import { searchPublicCharacters } from "@/lib/discover/discover-search";
import type { DiscoverSearchPage } from "@/lib/discover/discover-search-row";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { searchTerms } from "@/lib/search-terms";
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
import { getResumeInfoMap } from "@/lib/chat/chats";
import { CHARACTERS_PATH, IDEA_NEW_PATH, chatUrl } from "@/lib/app-urls";
import { applyTemplating } from "@/lib/prompts/templating";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PublicShell } from "@/components/public-shell";
import { DiscordShowcase } from "@/components/discord-showcase";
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
type DiscoverItem = DiscoverBrowserItem & { character: Character };

/** How many "Jump back in" cards lead the page (4 across on desktop, the rest
 *  a swipe away on mobile). The full list lives on /chats. */
const RESUME_CAP = 4;

// The tag stoplist + display filter moved to @/lib/community/tags in slice 6c:
// /t/[tag] has to agree with Discover about which tags are real doorways.

const MAX_SUGGESTIONS = 8;

/** The most-used (non-stoplisted) tags, as one-tap filter chips. */
const buildPopularTags = (items: DiscoverItem[]): string[] =>
  popularTags(items.map((i) => i.character), MAX_SUGGESTIONS);

// `/` is Discover: the shared public library as ONE ranked grid. The page is
// inverted relative to a shelf-per-theme layout — "Jump back in" leads for a
// returning viewer, a sticky toolbar carries search + sort + the curated views
// as chips, and everything below is a single grid led by today's spotlight
// tile. Filtering happens in place; nothing navigates. A card opens the
// character sheet (the /c/ page, as an overlay — see discover-card.tsx); its
// Chat pill is the one door into a conversation: the viewer's existing chat for a
// card they already own ("Saved ✓"), else /start (clone-then-chat). Their own
// characters live on /characters.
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
    viewer,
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
    // `{{user}}` for the blurbs — one derivation shared with the search route,
    // so page 0 and page 2 of a search template the same name.
    user ? discoverViewerFor(user) : Promise.resolve(GUEST_VIEWER),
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

  const entryById = new Map(catalogEntries.map((e) => [e.publicId, e]));

  // A user "has" a public character when they own a lineage over the SAME
  // immutable snapshot — the clone shares the cardId, but it's a DIFFERENT
  // lineage (identity is per-user, §3.1). So dedupe by cardId, never by lineageId,
  // and resolve chat links against the viewer's OWN lineage (the clone). The
  // search route builds the same map per page (`ownedClonesByCard`).
  const clones: OwnedClones = new Map(
    own
      .filter((c) => !c.archived)
      .map((c) => [c.cardId, { ref: c.id, chatRef: resumeInfo.get(c.id)?.chatRef ?? null }]),
  );

  // Every card, through the ONE builder the search route uses too (gallery
  // frames, byline, remix badge, story count, saved/resume — batched, never
  // per card). A character whose catalog row left the live set between the
  // cached read and this request has no entry and renders no card (the next
  // revalidate drops it from the cache).
  const paired = publicCharacters.flatMap((character) => {
    const entry = entryById.get(character.id);
    return entry ? [{ character, entry }] : [];
  });
  const cards = await buildDiscoverCards(paired, viewer, clones);

  // Trending order doubles as the lead signal of the "Recommended" sort.
  const trendingRankById = new Map(trendingRanking.map((id, i) => [id, i]));

  const items: DiscoverItem[] = paired.map(({ character: c }, i) => {
    const row = cards[i];
    // `buildDiscoverCards` returns one row per input, in order.
    if (!row) throw new Error("discover: card builder returned a short page");
    // ONE key for every global signal: the catalog public id. (Before slice 5a's
    // version table these were keyed by the snapshot cardId, which meant a
    // character lost its whole standing the moment its creator published an
    // update — see discover-usage.ts.)
    const trendingRank = trendingRankById.get(c.id);
    return {
      ...row,
      character: c,
      createdAt: c.createdAt,
      // The viewer's recent-use is the one PER-USER signal, so it stays keyed by
      // their OWN lineage (the clone), resolved through the shared snapshot.
      lastUsedAt: resumeInfo.get(clones.get(c.cardId)?.ref ?? "")?.at ?? 0,
      popularity: popularityMap[c.id] ?? 0,
      reactions: reactionMap[c.id] ?? 0,
      chatStarted: entryById.get(c.id)?.chatStartedCount ?? 0,
      ...(trendingRank === undefined ? {} : { trendingRank }),
    };
  });

  // Alphabetical is the stable baseline order for the catalog; the client
  // browser re-sorts it (Recommended by default).
  const byName = [...items].sort((a, b) =>
    a.character.name.localeCompare(b.character.name)
  );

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
  const featured = items.filter((i) => featuredIds.has(i.character.id));
  const spotlightPool = (featured.length ? featured : items)
    .slice()
    .sort((a, b) => a.character.id.localeCompare(b.character.id));
  const spotlightItem = spotlightPool.length
    ? spotlightPool[Math.floor(displayNowMs() / MS_PER_DAY) % spotlightPool.length]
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
            viewer.userName
          );
  }
  const spotlightId = spotlightItem?.card.id ?? null;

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

  // The catalog handed to the client browser for the unfiltered grid (sorted
  // client-side over the ranked set). Built off byName so the pre-sort
  // baseline is alphabetical. Search and the tag filter run on the server now
  // (`/api/discover/search`), so no haystack or keyword list ships — the
  // keywords below exist only to decide which chips are worth offering.
  const browserItems: DiscoverBrowserItem[] = byName.map(
    ({ character: _character, ...item }) => item,
  );
  const keywordsOf = (item: DiscoverItem): string[] => [
    ...new Set(
      [
        ...item.character.summary.traits,
        ...item.character.tags,
        ...(segmentTokensById.get(item.character.id) ?? []),
        ...(viewTokensById.get(item.character.id) ?? []),
      ].map((t) => t.toLowerCase())
    ),
  ];

  // Chips are only rendered when they'd actually match something — a chip that
  // yields an empty grid is the "empty section" problem in a new costume. So
  // every candidate is checked against the keywords that really shipped.
  const shippedKeywords = new Set(byName.flatMap(keywordsOf));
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
    ...buildPopularTags(byName),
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
        snippet: applyTemplating(info?.snippet ?? "", c.name, viewer.userName),
      };
    });

  // A shared/refreshed FILTERED link renders its results on the server: page 0
  // of the same SQL search the client pages through, so the first paint is the
  // answer, not the browse grid flashing before a client fetch. The unfiltered
  // catalog above still ships — it is what "← Back to browse" shows.
  const initialResults: DiscoverSearchPage | undefined =
    initialTag || initialQuery
      ? await searchPublicCharacters(
          {
            terms: searchTerms(initialQuery),
            tag: initialTag,
            sort: initialSort,
            offset: 0,
            limit: LIST_PAGE_SIZE,
          },
          viewer,
        )
      : undefined;

  const body = (
    // Wider than the global `container` (1400px): Discover is a browsing grid,
    // so it uses the list-page ceiling (110rem) and keeps the container's exact
    // padding scale — the sticky toolbar's -mx-4/lg:-mx-8 bleed depends on it.
    <main className="mx-auto w-full max-w-[110rem] space-y-6 px-4 pb-6 pt-6 lg:px-8">
      {/* Page header. The top nav bar is gone, so the page owns its own title —
          and "Create character" is a page action now, not a nav item. Guests get
          the same row since the guest sidebar replaced the PublicHeader top bar
          (2026-08-26): there's no bar to double up with anymore, and the Create
          teaser bounces to /login?next= via the proxy. */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold -tracking-[0.02em]">Discover</h1>
          <p className="mt-0.5 text-[13.5px] text-muted-foreground">
            Pick a character to start chatting.
          </p>
        </div>
        {/* Desktop only: below lg the tab bar's centre "+" is the create door. */}
        <Link href={IDEA_NEW_PATH} className={cn(buttonVariants(), "hidden shrink-0 lg:inline-flex")}>
            <Plus className="mr-1.5 h-3.5 w-3.5" strokeWidth={2.4} />
            Create character
        </Link>
      </div>

      {items.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
            <p className="mb-4 text-muted-foreground">
              No public characters are available yet. Check back soon.
            </p>
            {userId ? (
              <div className="flex items-center justify-center gap-3">
                <Link href={CHARACTERS_PATH} className={buttonVariants()}>Go to my characters</Link>
                <Link href={IDEA_NEW_PATH} className={cn(buttonVariants({ variant: "outline" }), "gap-2")}>
                  <Plus className="size-4" aria-hidden />
                  Create a character
                </Link>
              </div>
            ) : (
              <div className="flex items-center justify-center gap-3">
                <Link href="/signup" className={buttonVariants()}>Create an account</Link>
                <Link href="/login" className={buttonVariants({ variant: "outline" })}>Sign in</Link>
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
            initialResults={initialResults}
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

  // The shell (full sidebar signed-in, guest sidebar logged-out) is
  // PublicShell — one definition shared with every public community page.
  return <PublicShell>{body}</PublicShell>;
}
