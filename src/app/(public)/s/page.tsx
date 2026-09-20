import type { Metadata } from "next";
import Link from "next/link";
import { CHATS_PATH } from "@/lib/app-urls";
import { prefetchSession } from "@/lib/auth/current-user";
import { attributionUsers } from "@/lib/community/profiles";
import {
  listPublishedChats,
  STORIES_FEED_CAP,
} from "@/lib/community/published-chats";
import { parseStoryIndexSort } from "@/lib/community/validators";
import { STORIES_PATH, storiesIndexUrl } from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import { nowMs } from "@/lib/now";
import { normalizeQuery, searchTerms } from "@/lib/search-terms";
import {
  DEFAULT_TIMEFRAME,
  TIMEFRAME_LABELS,
  parseTimeframe,
  timeframeCutoff,
  type Timeframe,
} from "@/lib/timeframe";
import { firstValue, type RawSearchParams } from "@/lib/url-params";
import { Button } from "@/components/ui/button";
import { PublicShell } from "@/components/public-shell";
import { StoriesToolbar } from "@/components/community/stories-toolbar";
import { StoryRows } from "@/components/community/story-rows";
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
 */

export const dynamic = "force-dynamic";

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

  const [rows] = await Promise.all([
    listPublishedChats(sort, { terms: searchTerms(q), since: timeframeCutoff(time, nowMs()) }),
    sessionPending,
  ]);

  // Publisher handles in ONE batch. Anonymous rows arrive with a null
  // publisher id (masked in the query), so they can never join here.
  const publishers = await attributionUsers(
    rows.map((r) => r.publisherUserId).filter((id): id is string => id !== null),
  );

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
      <main className="container mx-auto max-w-list py-10">
        <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b pb-6">
          <div className="space-y-1">
            <h1 className="text-3xl font-semibold tracking-tight">Stories</h1>
            <p className="text-sm text-muted-foreground" aria-live="polite">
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
            </p>
          </div>
          {/* The page's one primary action, where every list page keeps it (top
              right of the header: /characters "Create a character", /lorebooks
              "New lore book") — so users learn one place to look. Logged-out
              visitors ride the proxy's /login?next= bounce. */}
          <Link href={CHATS_PATH} data-attr="stories:publish">
            <Button>Publish yours</Button>
          </Link>
        </header>

        <StoriesToolbar q={q} sort={sort} time={time} />

        <div className="mt-4">
          {rows.length === 0 ? (
            filtered ? (
              <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-muted-foreground">
                <p className="mb-4">
                  {q ? `No stories match “${q}”` : "No stories in that time range"}
                  {q && time !== DEFAULT_TIMEFRAME ? " in that time range" : ""}.
                </p>
                <Link href={storiesIndexUrl({ sort })}>
                  <Button variant="outline">Clear filters</Button>
                </Link>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-muted-foreground">
                <p className="mb-4">No stories yet — publish a chat from your history to be first.</p>
                <Link href="/">
                  <Button>Browse characters</Button>
                </Link>
              </div>
            )
          ) : (
            <StoryRows
              rows={rows.map((r) => {
                const publisher = r.publisherUserId
                  ? publishers.get(r.publisherUserId)
                  : undefined;
                const byLabel =
                  publisher && !publisher.banned && publisher.handle
                    ? `@${publisher.handle}`
                    : "Anonymous";
                return {
                  publicId: r.publicId,
                  title: r.title,
                  // A shelf spanning many characters names each row's (§01's
                  // single-character shelves get the name from the page header).
                  by: `${byLabel} · with ${r.characterName}`,
                  messageCount: r.messageCount,
                  forkCount: r.forkCount,
                  viewCount: r.viewCount,
                  artCardId: r.characterCardId,
                };
              })}
            />
          )}
        </div>
      </main>
    </PublicShell>
  );
}
