import type { Metadata } from "next";
import Link from "next/link";
import { CHATS_PATH } from "@/lib/app-urls";
import { prefetchSession } from "@/lib/auth/current-user";
import { attributionUsers } from "@/lib/community/profiles";
import {
  listPublishedChats,
  STORIES_FEED_CAP,
} from "@/lib/community/published-chats";
import {
  PUBLISHED_CHAT_SORTS,
  PUBLISHED_CHAT_SORT_LABELS,
  type PublishedChatSort,
} from "@/lib/community/types";
import { parsePublishedChatSort } from "@/lib/community/validators";
import { STORIES_PATH } from "@/lib/community/urls";
import { withParam } from "@/lib/url-params";
import { ogMetadata } from "@/lib/community/og";
import { Button } from "@/components/ui/button";
import { PublicShell } from "@/components/public-shell";
import { FilterChip } from "@/components/community/filter-chip";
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
 * volume-gated (`storiesNavVisible`). Sort chips are plain `?sort=` links
 * (server state, shareable, no hydration); anonymity is enforced in the feed
 * query itself (an anonymous row's publisher id arrives as null).
 */

export const dynamic = "force-dynamic";

type PageProps = { searchParams: Promise<{ [key: string]: string | string[] | undefined }> };

/** The chip/return URL for a sort — the default sort is the bare canonical path. */
function hrefFor(sort: PublishedChatSort): string {
  return withParam(STORIES_PATH, "sort", sort === "top" ? null : sort);
}

/** `generateMetadata`, not static, so the OG card names the shelf being linked
 *  to. The CANONICAL stays sort-less on purpose: Top and New are two views of
 *  one page, not two pages. */
export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const raw = (await props.searchParams).sort;
  const sort = parsePublishedChatSort(typeof raw === "string" ? raw : undefined);
  return {
    title: "Stories · Char",
    description: "Every chat the community has published, newest and most read.",
    alternates: { canonical: STORIES_PATH },
    ...ogMetadata("st", sort),
  };
}

export default async function StoriesPage(props: PageProps) {
  // Kicked off before any await so the session rides alongside the feed query
  // (the test:session-prefetch pattern).
  const sessionPending = prefetchSession();

  const raw = (await props.searchParams).sort;
  const sort = parsePublishedChatSort(typeof raw === "string" ? raw : undefined);

  const [rows] = await Promise.all([listPublishedChats(sort), sessionPending]);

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
          3xl heading, one-line count, then a toolbar row above the rows. */}
      <main className="container mx-auto max-w-list py-10">
        <header className="mb-6 space-y-1 border-b pb-6">
          <h1 className="text-3xl font-semibold tracking-tight">Stories</h1>
          <p className="text-sm text-muted-foreground">
            {rows.length === 0
              ? "Chats the community has published. Publish one of yours to be first."
              : rows.length === STORIES_FEED_CAP
                ? `Showing the first ${STORIES_FEED_CAP} stories · read one, then fork it or start your own.`
                : `${rows.length} ${rows.length === 1 ? "story" : "stories"} · read one, then fork it or start your own.`}
          </p>
        </header>

        <div className="flex flex-wrap items-center gap-3">
          <nav
            aria-label="Sort"
            className="flex gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {PUBLISHED_CHAT_SORTS.map((option) => (
              <FilterChip key={option} href={hrefFor(option)} active={option === sort}>
                {PUBLISHED_CHAT_SORT_LABELS[option]}
              </FilterChip>
            ))}
          </nav>
          {/* The page's one primary action — read stories, publish yours.
              Logged-out visitors ride the proxy's /login?next= bounce. */}
          <Link
            href={CHATS_PATH}
            data-attr="stories:publish"
            className="ml-auto rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Publish yours
          </Link>
        </div>

        <div className="mt-4">
          {rows.length === 0 ? (
            <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-muted-foreground">
              <p className="mb-4">No stories yet — publish a chat from your history to be first.</p>
              <Link href="/">
                <Button>Browse characters</Button>
              </Link>
            </div>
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
