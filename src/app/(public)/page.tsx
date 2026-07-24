import Link from "next/link";
import { cookies } from "next/headers";
import { MS_PER_DAY, nowMs } from "@/lib/now";
import { MessagesSquare, Plus } from "lucide-react";
import { getSession } from "@/lib/auth/current-user";
import { genderThemeClass } from "@/lib/auth/demographics";
import { CONSENT_COOKIE } from "@/lib/auth/consent";
import { listCharacters, NO_DESCRIPTION, type Character } from "@/lib/characters/characters";
import { listPublicCharacters } from "@/lib/characters/public-library";
import {
  DISCOVER_SEGMENTS,
  getAllSegmentRankings,
} from "@/lib/discover/discover-segments";
import { getTrendingRanking } from "@/lib/discover/discover-trending";
import { getEngagingRanking } from "@/lib/discover/discover-engaging";
import { getCharacterPopularityMap } from "@/lib/discover/discover-popularity";
import {
  DISCOVER_VIEWS,
  NEW_VIEW_SIZE,
  VIEW_ENGAGING,
  VIEW_NEW,
  VIEW_STAFF_PICKS,
  VIEW_TRENDING,
} from "@/lib/discover/discover-rank";
import { listPersonas } from "@/lib/personas/personas";
import { getResumeInfoMap } from "@/lib/chat/chats";
import { applyTemplating } from "@/lib/prompts/templating";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { Button } from "@/components/ui/button";
import { AppNav } from "@/components/app-nav";
import { AppThemeShell } from "@/components/app-theme-shell";
import { DiscordIcon } from "@/components/brand-icons";
import { DiscordShowcase } from "@/components/discord-showcase";
import { SocialIconLink } from "@/components/social-links";
import { type DiscoverCardData } from "@/components/discover/discover-card";
import {
  DiscoverResumeRow,
  type ResumeCardData,
} from "@/components/discover/discover-resume-row";
import { buildCharacterPeek } from "@/components/discover/peek-data";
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

// Platform / format / model tags that ride along on imported cards but make
// poor discovery doorways (a "ROOT" or "GPT4" chip tells a browser nothing).
// Normalized (lowercased, alphanumerics only) for matching.
const TAG_STOPLIST = new Set([
  "tavern",
  "root",
  "oai",
  "cai",
  "gpt4",
  "gpt",
  "sfw",
  "nsfw",
  "meta",
  "helpers",
  "english",
  "ai",
  "v2alternategreetings",
  "expressions",
]);
const normTag = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A card's display-worthy tags — the stoplisted platform noise dropped. */
const displayTags = (c: Character) =>
  c.tags.filter((t) => {
    const k = normTag(t);
    return Boolean(k) && !TAG_STOPLIST.has(k);
  });

/** Marked NSFW via the reserved `nsfw` tag (any casing). */
const isNsfw = (c: Character) => c.tags.some((t) => normTag(t) === "nsfw");

// Minimal chrome for logged-out visitors — the full AppNav is authenticated
// (sign-out, per-user sections), so the public landing gets its own light bar.
// NOT sticky: the Discover toolbar below sticks at top-0 now that the signed-in
// shell has no top bar, so a sticky header here would sit under it and collide.
function PublicHeader({ discordOnline }: { discordOnline: number | null }) {
  return (
    <header className="border-b border-border/60 bg-background">
      {/* Same 110rem ceiling as the Discover body below so the edges align. */}
      <div className="mx-auto flex h-14 w-full max-w-[110rem] items-center gap-3 px-4 lg:px-8">
        <Link
          href="/"
          className="flex shrink-0 items-center gap-2 text-foreground transition-opacity hover:opacity-80"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-linear-to-br from-primary to-primary/70 text-primary-foreground shadow-xs shadow-primary/25">
            <MessagesSquare className="h-4 w-4" />
          </span>
          <span className="text-lg font-semibold tracking-tight">Char</span>
        </Link>
        <div className="flex flex-1 items-center justify-end gap-2">
          {/* Branded to match the AppNav Discord button — community zone
              first, set apart from the auth actions by the divider. */}
          <SocialIconLink
            platform="discord"
            location="nav"
            label="Join the Char Discord"
            className="flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md border border-[#5865F2]/50 bg-[#5865F2]/15 px-2.5 text-sm font-medium text-[#a5aef9] transition-colors hover:bg-[#5865F2]/30 hover:text-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <DiscordIcon className="h-4 w-4 text-[#7984f5]" />
            <span className="hidden sm:inline">
              Discord
              {discordOnline != null && (
                <span className="text-[#a5aef9]/70">
                  {" "}
                  · {discordOnline.toLocaleString()} online
                </span>
              )}
            </span>
          </SocialIconLink>
          {process.env.NEXT_PUBLIC_DISCORD_INVITE_URL && (
            <div className="mx-1 h-6 w-px bg-border" aria-hidden />
          )}
          <Link href="/login">
            <Button variant="ghost" size="sm">
              Sign in
            </Button>
          </Link>
          <Link href="/signup">
            <Button size="sm">Create account</Button>
          </Link>
        </div>
      </div>
    </header>
  );
}

const MAX_SUGGESTIONS = 8;

/** The most-used (non-stoplisted) tags, as one-tap filter chips. */
function buildPopularTags(items: DiscoverItem[]): string[] {
  const byTag = new Map<string, { label: string; count: number }>();
  for (const item of items) {
    const seen = new Set<string>();
    for (const tag of item.character.tags) {
      const key = normTag(tag);
      if (!key || TAG_STOPLIST.has(key) || seen.has(key)) continue;
      seen.add(key);
      const bucket = byTag.get(key);
      if (bucket) bucket.count += 1;
      else byTag.set(key, { label: tag, count: 1 });
    }
  }
  return [...byTag.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, MAX_SUGGESTIONS)
    .map((b) => b.label);
}

// `/` is Discover: the shared public library as ONE ranked grid. The page is
// inverted relative to a shelf-per-theme layout — "Jump back in" leads for a
// returning viewer, a sticky toolbar carries search + sort + the curated views
// as chips, and everything below is a single grid led by today's spotlight
// tile. Filtering happens in place; nothing navigates. For signed-in viewers,
// cards they already own are marked "Saved ✓" and link to their existing chat;
// everything else opens via /start (clone-then-chat). Their own characters live
// on /library.
export default async function Home(
  props: {
    searchParams: Promise<{ tag?: string | string[]; q?: string | string[] }>;
  }
) {
  const searchParams = await props.searchParams;
  // A shared/refreshed link can carry a filter (?tag=, ?q=) so the page renders
  // already filtered; the client browser keeps it in sync from there.
  const firstParam = (v: string | string[] | undefined) =>
    (Array.isArray(v) ? v[0] : v)?.trim() || "";
  const initialTag = firstParam(searchParams.tag) || null;
  const initialQuery = firstParam(searchParams.q);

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
  ] = await Promise.all([
    listPublicCharacters(),
    userId ? listCharacters(userId) : Promise.resolve<Character[]>([]),
    userId ? listPersonas(userId) : Promise.resolve(null),
    userId
      ? getResumeInfoMap(userId)
      : Promise.resolve<Awaited<ReturnType<typeof getResumeInfoMap>>>({}),
    getDiscordOnlineCount(),
    getAllSegmentRankings(),
    getTrendingRanking(),
    getEngagingRanking(),
    getCharacterPopularityMap(),
  ]);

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
      const resumeChatId = resumeInfo[ownedClone.id]?.chatId ?? null;
      href = resumeChatId
        ? `/chat/${encodeURIComponent(ownedClone.id)}/${encodeURIComponent(resumeChatId)}`
        : `/chat/${encodeURIComponent(ownedClone.id)}`;
    } else {
      // /start clones the public character (by its lineage id) into the viewer's
      // library (or bounces to /login).
      href = `/start/${encodeURIComponent(c.id)}`;
    }
    return {
      character: c,
      card: {
        id: c.id,
        name: c.name,
        avatarPath: c.avatarPath,
        blurb: applyTemplating(c.summary.blurb, c.name, userName),
        traits: c.summary.traits,
        tags: displayTags(c),
        saved,
        href,
        peek: buildCharacterPeek(c, userName, { saved, href }),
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

  // Today's spotlight: rotate daily so the top feels alive without flickering
  // within a day. Prefer staff favorites (the curated best); fall back to the
  // whole catalog. Sort the pool by id so the daily index is deterministic.
  const favorites = sfwItems.filter((i) => i.character.favorite);
  const spotlightPool = (favorites.length ? favorites : sfwItems)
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

  // The curated views (Trending / New / Staff picks / Where the hours go) are
  // chips over the one grid, not shelves above it — so membership ships the
  // same way segment membership does: as a synthetic keyword on the card. Same
  // ranked sets as before, keyed by the snapshot cardId (usage-derived
  // rankings) or resolved from the card itself.
  const viewTokensById = new Map<string, string[]>();
  const addView = (cardIds: Iterable<string>, label: string) => {
    const token = label.toLowerCase();
    for (const id of cardIds) {
      const arr = viewTokensById.get(id) ?? [];
      arr.push(token);
      viewTokensById.set(id, arr);
    }
  };
  addView(trendingRanking, VIEW_TRENDING);
  addView(engagingRanking, VIEW_ENGAGING);
  addView(favorites.map((i) => i.character.cardId), VIEW_STAFF_PICKS);
  addView(
    // Newest first, by creation time. Cards with no known createdAt are dropped
    // rather than sorted to the bottom as "old".
    items
      .filter((i) => i.character.createdAt > 0)
      .sort((a, b) => b.character.createdAt - a.character.createdAt)
      .slice(0, NEW_VIEW_SIZE)
      .map((i) => i.character.cardId),
    VIEW_NEW
  );

  // Trending order doubles as the lead signal of the "Recommended" sort.
  const trendingRankById = new Map(trendingRanking.map((id, i) => [id, i]));

  // The full catalog handed to the client browser for live search / filter /
  // sort. keywords (traits + tags + segment + view tokens) power both chip
  // filtering and free-text match. Built off byName so the pre-sort baseline is
  // alphabetical.
  const browserItems: DiscoverBrowserItem[] = browserSource.map((item) => {
    const cardId = item.character.cardId;
    const trendingRank = trendingRankById.get(cardId);
    return {
      card: item.card,
      keywords: [
        ...new Set(
          [
            ...item.character.summary.traits,
            ...item.character.tags,
            // Rankings come from usage_event → keyed by cardId (snapshot).
            ...(segmentTokensById.get(cardId) ?? []),
            ...(viewTokensById.get(cardId) ?? []),
          ].map((t) => t.toLowerCase())
        ),
      ],
      createdAt: item.character.createdAt,
      // The viewer's recent-use is keyed by their OWN lineage (the clone); usage
      // popularity is global and keyed by the shared snapshot cardId.
      lastUsedAt: resumeInfo[ownByCard.get(cardId)?.id ?? ""]?.at ?? 0,
      popularity: popularityMap[cardId] ?? 0,
      ...(trendingRank === undefined ? {} : { trendingRank }),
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
    .filter((c) => !c.archived && resumeInfo[c.id]?.started)
    .sort((a, b) => (resumeInfo[b.id]?.at ?? 0) - (resumeInfo[a.id]?.at ?? 0))
    .slice(0, RESUME_CAP)
    .map((c) => {
      const info = resumeInfo[c.id];
      return {
        id: c.id,
        name: c.name,
        avatarPath: c.avatarPath,
        href: `/chat/${encodeURIComponent(c.id)}/${encodeURIComponent(info?.chatId ?? "")}`,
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
          <Link href="/characters/new" className="shrink-0">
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
                <Link href="/library">
                  <Button>Go to my characters</Button>
                </Link>
                <Link href="/characters/new">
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

  // Discover is the one page that serves both states. Signed in, it renders the
  // same shell every (app) page gets; logged out, the lightweight public bar.
  //
  // AppThemeShell is repeated here (it normally lives in (app)/layout.tsx, which
  // does NOT cover this route group) because the sidebar is now persistent across
  // `/` and the rest of the app — without it the chrome would visibly change
  // accent as you moved between Discover and Chats. Logged-out visitors get no
  // theme and keep the house blue.
  return userId ? (
    <AppThemeShell
      initialThemeClass={genderThemeClass(user?.gender)}
      isAdmin={user?.role === "admin"}
    >
      <AppNav
        isAdmin={user?.role === "admin"}
        userName={user?.name ?? ""}
        userEmail={user?.email ?? ""}
        discordOnline={discordOnline}
      >
        {body}
      </AppNav>
    </AppThemeShell>
  ) : (
    <>
      <PublicHeader discordOnline={discordOnline} />
      {body}
    </>
  );
}
