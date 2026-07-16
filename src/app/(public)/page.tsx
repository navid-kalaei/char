import Link from "next/link";
import { cookies } from "next/headers";
import { nowMs } from "@/lib/now";
import { MessagesSquare } from "lucide-react";
import { getSession } from "@/lib/auth/current-user";
import { isAdultBirthdate } from "@/lib/auth/demographics";
import { readArchivedIds } from "@/lib/characters/character-archive";
import { listCharacters, NO_DESCRIPTION, type Character } from "@/lib/characters/characters";
import { listPublicCharacters } from "@/lib/characters/public-library";
import {
  DISCOVER_SEGMENTS,
  getAllSegmentRankings,
} from "@/lib/discover/discover-segments";
import { getTrendingRanking } from "@/lib/discover/discover-trending";
import { getEngagingRanking } from "@/lib/discover/discover-engaging";
import { getCharacterPopularityMap } from "@/lib/discover/discover-popularity";
import { listPersonas } from "@/lib/personas/personas";
import { getResumeChatMap, getCharacterActivityMap } from "@/lib/chat/chats";
import { applyTemplating } from "@/lib/prompts/templating";
import { getDiscordOnlineCount } from "@/lib/discord/discord-widget";
import { Button } from "@/components/ui/button";
import { AppNav } from "@/components/app-nav";
import { DiscordIcon } from "@/components/brand-icons";
import { DiscordShowcase } from "@/components/discord-showcase";
import { SocialIconLink } from "@/components/social-links";
import { DiscoverHero, type DiscoverHeroData } from "@/components/discover/discover-hero";
import { DiscoverRow } from "@/components/discover/discover-row";
import { type DiscoverCardData } from "@/components/discover/discover-card";
import { buildCharacterPeek } from "@/components/discover/peek-data";
import {
  DiscoverBrowser,
  type DiscoverBrowserItem,
} from "@/components/discover/discover-browser";

export const dynamic = "force-dynamic";

// A public character paired with its display card. We keep the full Character
// (tags / favorite / createdAt) for bucketing into rows, and the pre-resolved
// card data for rendering — built once, reused across hero, rows, and grid.
interface DiscoverItem {
  character: Character;
  card: DiscoverCardData;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ROW_CAP = 16;
const MAX_TAG_ROWS = 8;

// Platform / format / model tags that ride along on imported cards but make
// poor discovery doorways (a "ROOT" or "GPT4" row tells a browser nothing).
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
function PublicHeader({ discordOnline }: { discordOnline: number | null }) {
  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur-sm supports-backdrop-filter:bg-background/60">
      <div className="container mx-auto flex h-14 items-center gap-3">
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

/** Build the ranked, capped list of tag rows from the catalog. A tag earns a
 *  row only when at least two characters share it (a one-card "row" is noise);
 *  the most-used tags come first. */
function buildTagRows(items: DiscoverItem[]): { tag: string; cards: DiscoverCardData[] }[] {
  // Group case-insensitively but keep the first-seen display casing. Imported
  // cards often carry the same tag in several spellings ("anypov" + "Any POV");
  // dedupe per card so one character can't land in the same row twice — the
  // row keys <li>s by character id, so a repeat is a duplicate React key.
  const byTag = new Map<string, { label: string; items: DiscoverItem[] }>();
  for (const item of items) {
    const seen = new Set<string>();
    for (const tag of item.character.tags) {
      const key = normTag(tag);
      if (!key || TAG_STOPLIST.has(key) || seen.has(key)) continue;
      seen.add(key);
      const bucket = byTag.get(key);
      if (bucket) bucket.items.push(item);
      else byTag.set(key, { label: tag, items: [item] });
    }
  }
  return [...byTag.values()]
    .filter((b) => b.items.length >= 2)
    .sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label))
    .slice(0, MAX_TAG_ROWS)
    .map((b) => ({ tag: b.label, cards: b.items.slice(0, ROW_CAP).map((i) => i.card) }));
}

const MAX_SUGGESTIONS = 8;

/** The most-used (non-stoplisted) tags, as one-tap search suggestion chips.
 *  Same ranking as the themed rows, but a tag needn't reach the 2-card row
 *  threshold to make a useful search doorway. */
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

// `/` is Discover: the shared public library, presented as a destination rather
// than a database dump — a rotating hero spotlight, themed horizontal rows, and
// a full catalog grid below. For signed-in viewers, cards they already own are
// marked "Saved ✓" and link to their existing chat; everything else opens via
// /start (clone-then-chat). The user's own characters live on /library.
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
    resumeChatMap,
    activityMap,
    archivedIds,
    discordOnline,
    segmentRankings,
    trendingRanking,
    engagingRanking,
    popularityMap,
  ] = await Promise.all([
    listPublicCharacters(),
    userId ? listCharacters(userId) : Promise.resolve<Character[]>([]),
    userId ? listPersonas(userId) : Promise.resolve(null),
    userId ? getResumeChatMap(userId) : Promise.resolve<Record<string, string>>({}),
    userId ? getCharacterActivityMap(userId) : Promise.resolve<Record<string, number>>({}),
    userId ? readArchivedIds(userId) : Promise.resolve(new Set<string>()),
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
      const resumeChatId = resumeChatMap[ownedClone.id] ?? null;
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
        nsfw: isNsfw(c),
      },
    };
  });

  // Alphabetical is the stable baseline order for the full catalog grid.
  const byName = [...items].sort((a, b) =>
    a.character.name.localeCompare(b.character.name)
  );

  // SSR/promotional surfaces (hero, themed rows, staff picks, suggestions) can't
  // react to the client-side age toggle, so NSFW is never surfaced there — it's
  // only revealed in the catalog grid + search once the gate is passed.
  const sfwItems = items.filter((i) => !isNsfw(i.character));
  const sfwByName = byName.filter((i) => !isNsfw(i.character));

  // Hero: rotate daily so the top feels alive without flickering within a day.
  // Prefer staff favorites (the curated best); fall back to the whole catalog.
  // Sort the pool by id so the daily index is deterministic.
  const favorites = sfwItems.filter((i) => i.character.favorite);
  const heroPool = (favorites.length ? favorites : sfwItems)
    .slice()
    .sort((a, b) => a.character.id.localeCompare(b.character.id));
  const heroItem = heroPool.length
    ? heroPool[Math.floor(nowMs() / DAY_MS) % heroPool.length]
    : null;
  const hero: DiscoverHeroData | null = heroItem
    ? {
        id: heroItem.character.id,
        name: heroItem.character.name,
        // The hero is cinematic — a "No description provided." placeholder reads
        // as broken, so suppress it (the name + traits carry the spotlight).
        hook:
          heroItem.card.blurb ||
          (heroItem.character.shortDescription === NO_DESCRIPTION
            ? ""
            : applyTemplating(heroItem.character.shortDescription, heroItem.character.name, userName)),
        traits: heroItem.character.summary.traits,
        avatarPath: heroItem.character.avatarPath,
        saved: heroItem.card.saved,
        href: heroItem.card.href,
        cta: heroItem.card.saved ? "Continue chatting" : "Start chatting",
        peek: heroItem.card.peek,
      }
    : null;

  // Themed rows. Each renders only when it has cards, so a sparse library
  // gracefully collapses to just the hero + the full catalog grid below.
  // Newest characters first, by creation time. Cards with no known createdAt
  // are dropped rather than sorted to the bottom as "old".
  const newCharacters = sfwItems
    .filter((i) => i.character.createdAt > 0)
    .sort((a, b) => b.character.createdAt - a.character.createdAt)
    .slice(0, ROW_CAP)
    .map((i) => i.card);
  const staffPicks = favorites.slice(0, ROW_CAP).map((i) => i.card);
  const tagRows = buildTagRows(sfwByName);
  const popularTags = buildPopularTags(sfwByName);

  // NSFW age gate for Discover. We never just hide the toggle — NSFW cards are
  // dropped from the payload entirely, so hasNsfw goes false in the browser and
  // no After Dark affordance can render.
  //   - Signed in: gated on the stored birthdate (the authoritative age).
  //   - Logged out: gated on the `char_age` cookie the first-visit age modal
  //     sets (we have no birthdate for them). Absent or "minor" → SFW only;
  //     "adult" → mature content is sent. Self-attested, but a "no" actually
  //     withholds the data rather than hiding it client-side. Chatting always
  //     requires login + adult birthdate (chat room/API enforce the real block).
  const ageCookie = (await cookies()).get("char_age")?.value;
  const ageConfirmedAdult = ageCookie === "adult";
  const hideNsfw = user
    ? !isAdultBirthdate(user.birthdate)
    : !ageConfirmedAdult;
  // Show the first-visit modal only to logged-out visitors who haven't answered.
  const needsAgeConfirm = !user && ageCookie == null;
  const browserSource = hideNsfw ? byName.filter((i) => !isNsfw(i.character)) : byName;

  // Gender-segment membership → synthetic search keywords. A character ranked
  // into a segment gets that segment's title (lowercased) as an extra keyword,
  // so the catalog filter chip "Loved by the girls" narrows to exactly that set.
  // This is the discoverability path: a viewer who isn't shown a segment's ROW
  // (wrong gender) can still browse it by tapping the chip.
  const segmentTokensById = new Map<string, string[]>();
  for (const seg of DISCOVER_SEGMENTS) {
    const token = seg.title.toLowerCase();
    for (const id of segmentRankings[seg.gender] ?? []) {
      const arr = segmentTokensById.get(id) ?? [];
      arr.push(token);
      segmentTokensById.set(id, arr);
    }
  }

  // The full catalog handed to the client browser for live search / filter /
  // sort. keywords (traits + tags + segment tokens) power both chip filtering
  // and free-text match; lastUsedAt drives the "Recently used" sort. Built off
  // byName so the pre-sort baseline is alphabetical.
  const browserItems: DiscoverBrowserItem[] = browserSource.map((item) => ({
    card: item.card,
    keywords: [
      ...new Set(
        [
          ...item.character.summary.traits,
          ...item.character.tags,
          // Segment rankings come from usage_event → keyed by cardId (snapshot).
          ...(segmentTokensById.get(item.character.cardId) ?? []),
        ].map((t) => t.toLowerCase())
      ),
    ],
    createdAt: item.character.createdAt,
    // The viewer's recent-use is keyed by their OWN lineage (the clone); usage
    // popularity is global and keyed by the shared snapshot cardId.
    lastUsedAt: activityMap[ownByCard.get(item.character.cardId)?.id ?? ""] ?? 0,
    popularity: popularityMap[item.character.cardId] ?? 0,
    nsfw: isNsfw(item.character),
  }));

  // The viewer's own gender shelf, shown only to a matching viewer and placed
  // near the top of the feed. Built from SFW items (like every SSR shelf — they
  // can't react to the client age toggle), ordered by the segment ranking.
  const viewerGender = user?.gender ?? null;
  const matchedSegment =
    DISCOVER_SEGMENTS.find((s) => s.gender === viewerGender) ?? null;
  // Trending / engaging / segment rankings are usage-derived → keyed by the
  // snapshot cardId, so index public cards by cardId (not the lineage id).
  const sfwCardById = new Map(sfwItems.map((i) => [i.character.cardId, i.card]));
  const matchedRealCards = matchedSegment
    ? (segmentRankings[matchedSegment.gender] ?? [])
        .map((id) => sfwCardById.get(id))
        .filter((c): c is DiscoverCardData => Boolean(c))
        .slice(0, ROW_CAP)
    : [];

  // Cold start: never show a matching viewer an empty shelf. When their segment
  // has no ranked characters yet, fill it with a daily-rotating slice of the
  // catalog (deterministic within a day, like the hero, so it doesn't reshuffle
  // on every refresh) so the row still feels alive until real data accrues.
  const FALLBACK_TARGET = 12;
  const segmentRowFallback = Boolean(
    matchedSegment && matchedRealCards.length === 0 && sfwItems.length
  );
  let matchedSegmentCards = matchedRealCards;
  if (segmentRowFallback) {
    const ordered = sfwItems
      .slice()
      .sort((a, b) => a.character.id.localeCompare(b.character.id));
    const offset = ordered.length
      ? Math.floor(nowMs() / DAY_MS) % ordered.length
      : 0;
    matchedSegmentCards = [...ordered.slice(offset), ...ordered.slice(0, offset)]
      .slice(0, FALLBACK_TARGET)
      .map((i) => i.card);
  }

  // Segment filter chips — surfaced to everyone (matching viewer or not) so any
  // user can browse a segment's set. Only segments with members get a chip.
  const segmentSuggestions = DISCOVER_SEGMENTS.filter(
    (s) => (segmentRankings[s.gender] ?? []).length > 0
  ).map((s) => s.title);

  // "Trending now": globally ranked by engagement velocity (see
  // discover-trending.ts), shown to everyone. SFW-only like every SSR shelf;
  // maps the ranked ids onto cards, dropping any not in the public catalog.
  const trendingCards = trendingRanking
    .map((id) => sfwCardById.get(id))
    .filter((c): c is DiscoverCardData => Boolean(c))
    .slice(0, ROW_CAP);

  // "Where the hours go": the depth shelf — characters people sink the longest
  // conversations into (see discover-engaging.ts). SFW-only like every SSR
  // shelf; maps ranked ids onto cards, dropping any not in the public catalog.
  const engagingCards = engagingRanking
    .map((id) => sfwCardById.get(id))
    .filter((c): c is DiscoverCardData => Boolean(c))
    .slice(0, ROW_CAP);

  // §3 personal sections: the viewer's own roster, surfaced above Discover as
  // two tidy shelves. "Continue" = characters they already have a chat with
  // (fastest re-entry, most-recent first); "Your characters" = the rest of what
  // they own. The full, searchable roster lives on /library — here we show a
  // capped slice, so each shelf stays finite while Discover below is the feed.
  const ownActive = own.filter((c) => !c.archived);
  const ownCard = (c: Character): DiscoverCardData => {
    const resumeChatId = resumeChatMap[c.id] ?? null;
    const href = resumeChatId
      ? `/chat/${encodeURIComponent(c.id)}/${encodeURIComponent(resumeChatId)}`
      : `/chat/${encodeURIComponent(c.id)}`;
    return {
      id: c.id,
      name: c.name,
      avatarPath: c.avatarPath,
      blurb: applyTemplating(c.summary.blurb, c.name, userName),
      traits: c.summary.traits,
      tags: displayTags(c),
      saved: true,
      href,
      peek: buildCharacterPeek(c, userName, { saved: true, href }),
    };
  };
  const continueCards = ownActive
    .filter((c) => resumeChatMap[c.id])
    .sort((a, b) => (activityMap[b.id] ?? 0) - (activityMap[a.id] ?? 0))
    .slice(0, ROW_CAP)
    .map(ownCard);
  const yoursCards = ownActive
    .filter((c) => !resumeChatMap[c.id])
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, ROW_CAP)
    .map(ownCard);
  const personalSections =
    continueCards.length || yoursCards.length ? (
      <>
        {continueCards.length ? (
          <DiscoverRow icon="▸" title="Continue" items={continueCards} />
        ) : null}
        {yoursCards.length ? (
          <DiscoverRow title="Your characters" items={yoursCards} />
        ) : null}
      </>
    ) : null;

  return (
    <>
      {userId ? (
        <AppNav
          isAdmin={user?.role === "admin"}
          archivedCount={archivedIds.size}
          userName={user?.name ?? ""}
          userEmail={user?.email ?? ""}
          discordOnline={discordOnline}
        />
      ) : (
        <PublicHeader discordOnline={discordOnline} />
      )}

      <main className="container mx-auto space-y-10 py-8">
        <header>
          <h1 className="text-3xl font-semibold tracking-tight">
            {userId ? `Welcome back, ${userName}` : "Find your character"}
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {userId
              ? "Pick up where you left off, revisit your characters, or discover someone new."
              : "Browse the shared library — sign in to start chatting."}
          </p>
        </header>

        <DiscordShowcase onlineCount={discordOnline} />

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
            suggestions={[...segmentSuggestions, ...popularTags]}
            initialTag={initialTag}
            initialQuery={initialQuery}
            personalSections={personalSections}
            defaultSort={userId ? "recent" : "popular"}
            needsAgeConfirm={needsAgeConfirm}
          >
            {hero ? <DiscoverHero {...hero} /> : null}

            {trendingCards.length ? (
              <DiscoverRow icon="🔥" title="Trending now" items={trendingCards} />
            ) : null}
            {matchedSegment && matchedSegmentCards.length ? (
              <DiscoverRow
                icon={matchedSegment.icon}
                title={matchedSegment.title}
                items={matchedSegmentCards}
                exploreTag={segmentRowFallback ? undefined : matchedSegment.title}
              />
            ) : null}
            {engagingCards.length ? (
              <DiscoverRow icon="🕰️" title="Where the hours go" items={engagingCards} />
            ) : null}
            <DiscoverRow icon="✨" title="New characters" items={newCharacters} />
            <DiscoverRow icon="🌙" title="Staff picks" items={staffPicks} />
            {tagRows.map((row) => (
              <DiscoverRow
                key={row.tag}
                title={row.tag}
                items={row.cards}
                exploreTag={row.tag}
              />
            ))}
          </DiscoverBrowser>
        )}
      </main>
    </>
  );
}
