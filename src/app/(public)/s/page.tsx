import { Page } from "@/components/page";
import type { Metadata } from "next";
import Link from "next/link";
import { CHATS_PATH } from "@/lib/app-urls";
import { prefetchSession } from "@/lib/auth/current-user";
import { attributionUsers, toAttribution } from "@/lib/community/profiles";
import { getStoryReactionCountMap } from "@/lib/community/reactions";
import type { StoryIndexSort } from "@/lib/community/types";
import { getActivePersona } from "@/lib/personas/personas";
import { plainExcerpt } from "@/lib/community/excerpt";
import {
  listPublishedChats,
  STORIES_FEED_CAP,
  storyOpenings,
} from "@/lib/community/published-chats";
import { parseStoryIndexSort } from "@/lib/community/validators";
import { STORIES_PATH, storiesIndexUrl } from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import { displayNowMs } from "@/lib/now";
import { normalizeQuery, searchTerms } from "@/lib/search-terms";
import {
  DEFAULT_TIMEFRAME,
  TIMEFRAME_LABELS,
  parseTimeframe,
  timeframeCutoff,
  type Timeframe,
} from "@/lib/timeframe";
import { firstValue, type RawSearchParams } from "@/lib/url-params";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ListPageHeader } from "@/components/list-page-header";
import { PublicShell } from "@/components/public-shell";
import { StoriesToolbar } from "@/components/community/stories-toolbar";
import { StoryCards, type StoryEmphasis } from "@/components/community/story-card";
import { TrackEntityView } from "@/components/community/track-entity-view";

/**
 * `/s` — the global stories index: every live published chat, on the `/i`
 * gallery template (slice-1b public-page shape: `(public)` gates inherited,
 * server-rendered, canonical metadata, TrackEntityView, no `loading.tsx` —
 * streaming would flush a 200 before `notFound()` could set the status).
 *
 * No launch flag, unlike `/i`: every row here is already public via the
 * `/c/[id]` shelves, so the index reveals nothing — only the NAV entry is
 * volume-gated (`storiesNavVisible`). Anonymity is enforced in the feed query
 * itself (an anonymous row's publisher id arrives as null).
 *
 * View state is the URL, defaults omitted: `?q=` (search title/description/
 * character), `?sort=` (Trending default), `?time=` (published within — the
 * same window vocabulary `/chats` uses for last activity). The toolbar is the
 * one writer (`storiesIndexUrl`); this page only parses, so an unknown value
 * renders the default view rather than an error.
 *
 * Rows are `StoryCards` (2026-09-20 redesign): the whole card opens the story,
 * and the creator, the character, Continue (fork) and Chat are each their own
 * door. The metric the current sort orders by is always rendered (zero
 * included) and set in the foreground — a list sorted by views shows the views.
 */

export const dynamic = "force-dynamic";

/** Which fact each sort puts in the foreground on every card. A closed map over
 *  the sort union, so a new sort must declare its emphasis (rule 5). */
const SORT_EMPHASIS: Record<StoryIndexSort, StoryEmphasis | null> = {
  trending: null,
  new: "published",
  viewed: "views",
  top: "forks",
  messages: "messages",
};

type PageProps = { searchParams: Promise<RawSearchParams> };

/** `generateMetadata`, not static, so the OG card names the shelf being linked
 *  to. The CANONICAL stays view-less on purpose: sorts, windows and searches
 *  are views of one page, not pages — and a SEARCH result is thin content that
 *  should never be indexed as one. */
export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const sp = await props.searchParams;
  const sort = parseStoryIndexSort(firstValue(sp.sort));
  const searching = normalizeQuery(firstValue(sp.q)) !== "";
  return {
    title: "Stories · Char",
    description: "Every chat the community has published, newest and most read.",
    alternates: { canonical: STORIES_PATH },
    ...(searching ? { robots: { index: false, follow: true } } : {}),
    ...ogMetadata("st", sort),
  };
}

/** The header's one-line summary: what is shown, under which filters. */
function summaryLine({
  count,
  q,
  time,
  filtered,
}: {
  count: number;
  q: string;
  time: Timeframe;
  filtered: boolean;
}): string {
  if (count === 0 && !filtered) {
    return "Chats the community has published. Publish one of yours to be first.";
  }
  const noun = count === 1 ? "story" : "stories";
  const shown = count === STORIES_FEED_CAP ? `Showing the first ${STORIES_FEED_CAP} stories` : `${count} ${noun}`;
  const parts = [
    q ? `${shown} matching “${q}”` : shown,
    time !== DEFAULT_TIMEFRAME ? `published in the ${TIMEFRAME_LABELS[time].toLowerCase()}` : null,
  ].filter(Boolean);
  return filtered ? parts.join(" · ") : `${parts.join(" · ")} · read one, then fork it or start your own.`;
}

export default async function StoriesPage(props: PageProps) {
  // Kicked off before any await so the session rides alongside the feed query
  // (the test:session-prefetch pattern).
  const sessionPending = prefetchSession();

  const sp = await props.searchParams;
  const sort = parseStoryIndexSort(firstValue(sp.sort));
  const time = parseTimeframe(firstValue(sp.time));
  const q = normalizeQuery(firstValue(sp.q));
  const filtered = q !== "" || time !== DEFAULT_TIMEFRAME;

  const [rows, session, reactions] = await Promise.all([
    listPublishedChats(sort, { terms: searchTerms(q), since: timeframeCutoff(time, displayNowMs()) }),
    sessionPending,
    getStoryReactionCountMap(),
  ]);
  const viewerId = session?.user?.id ?? null;

  // Publisher handles in ONE batch. Anonymous rows arrive with a null
  // publisher id (masked in the query), so they can never join here.
  // Publisher handles in one batch, the viewer's persona (whose voice a fork
  // would speak in — the story page's rule) alongside: independent reads.
  const [publishers, viewerPersona, openings] = await Promise.all([
    attributionUsers(
      rows.map((r) => r.publisherUserId).filter((id): id is string => id !== null),
    ),
    viewerId ? getActivePersona(viewerId) : null,
    // Only the rows with no description need an opening line fetched.
    storyOpenings(rows.filter((r) => r.description === "").map((r) => r.publicId)),
  ]);
  const blurbOf = (r: (typeof rows)[number]) => {
    if (r.description !== "") return { kind: "description" as const, text: r.description };
    const opening = openings.get(r.publicId);
    const text = opening === undefined ? "" : plainExcerpt(opening);
    return text === "" ? null : { kind: "opening" as const, text };
  };
  const viewer = {
    signedIn: viewerId !== null,
    personaName: viewerPersona?.name ?? null,
    returnTo: storiesIndexUrl({ q, sort, time }),
  };

  return (
    <PublicShell>
      <TrackEntityView
        entity={{
          entity_kind: "stories",
          // The sort IS the entity here — the `/i` convention: "do people use
          // Top or New" is the question this page's analytics has.
          entity_id: sort,
          entity_name: "Stories",
          creator_handle: null,
        }}
      />
      {/* Same frame as /chats (chats/(index)/page.tsx): list-width container,
          3xl heading, one-line summary, then the shared search/sort/time
          toolbar above the rows. */}
      <Page>
        <ListPageHeader
          title="Stories"
          summary={
            <>
              {summaryLine({ count: rows.length, q, time, filtered })}
              {filtered ? (
                <>
                  {" · "}
                  {/* Drops the search and the window, keeps the sort — /chats'
                      "Clear filters" does the same (sort is a view, not a filter). */}
                  <Link
                    href={storiesIndexUrl({ sort })}
                    replace
                    scroll={false}
                    data-attr="stories:clear-filters"
                    className="text-foreground/80 underline-offset-4 hover:underline"
                  >
                    Clear filters
                  </Link>
                </>
              ) : null}
            </>
          }
          /* The page's one primary action, where every list page keeps it (top
             right of the header: /characters "Create a character", /lorebooks
             "New lore book") — so users learn one place to look. Logged-out
             visitors ride the proxy's /login?next= bounce. */
          action={
            <>
              {/* Phone: the `sm` size — no icon says "publish a story", so it
                  keeps its word, just not at full size beside the title (M-30). */}
              <Link
                href={CHATS_PATH}
                data-attr="stories:publish"
                className={cn(buttonVariants({ size: "sm" }), "sm:hidden")}
              >
                Publish yours
              </Link>
              <Link
                href={CHATS_PATH}
                data-attr="stories:publish"
                className={cn(buttonVariants(), "max-sm:hidden")}
              >
                Publish yours
              </Link>
            </>
          }
        />

        <StoriesToolbar q={q} sort={sort} time={time} />

        <div className="mt-4">
          {rows.length === 0 ? (
            filtered ? (
              <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-muted-foreground">
                <p className="mb-4">
                  {q ? `No stories match “${q}”` : "No stories in that time range"}
                  {q && time !== DEFAULT_TIMEFRAME ? " in that time range" : ""}.
                </p>
                <Link href={storiesIndexUrl({ sort })} className={buttonVariants({ variant: "outline" })}>Clear filters</Link>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-muted-foreground">
                <p className="mb-4">No stories yet — publish a chat from your history to be first.</p>
                <Link href="/" className={buttonVariants()}>Browse characters</Link>
              </div>
            )
          ) : (
            <StoryCards
              emphasis={SORT_EMPHASIS[sort]}
              viewer={viewer}
              rows={rows.map((r) => ({
                publicId: r.publicId,
                title: r.title,
                blurb: blurbOf(r),
                // Decision 1: a masked (anonymous) publisher id is null in the
                // feed itself, so it can never resolve to a chip with a link.
                attribution:
                  r.publisherUserId === null
                    ? { kind: "anonymous" }
                    : toAttribution(publishers.get(r.publisherUserId)),
                characterName: r.characterName,
                characterPublicId: r.characterPublicId,
                artCardId: r.characterCardId,
                messageCount: r.messageCount,
                forkCount: r.forkCount,
                viewCount: r.viewCount,
                reactionCount: reactions[r.publicId] ?? 0,
                publishedAt: r.publishedAt,
              }))}
            />
          )}
        </div>
      </Page>
    </PublicShell>
  );
}
