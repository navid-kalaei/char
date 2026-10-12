"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { useDiscoverFilters } from "@/lib/hooks/use-discover-filters";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { usePagedQuery } from "@/lib/hooks/use-paged-query";
import { normalizeQuery, SEARCH_DEBOUNCE_MS } from "@/lib/search-terms";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { DISCOVER_SEARCH_API } from "@/lib/api-urls";
import { withParam } from "@/lib/url-params";
import {
  DEFAULT_DISCOVER_SORT,
  sortComparator,
  type RankableCard,
} from "@/lib/discover/discover-rank";
import {
  DiscoverSearchPageSchema,
  type DiscoverSearchPage,
  type DiscoverSearchRow,
} from "@/lib/discover/discover-search-row";
import { DiscoverFilterContext } from "./discover-filter-context";
import { DiscoverFeed } from "./discover-feed";
import { DiscoverToolbar, type SortKey } from "./discover-toolbar";

// One catalog entry of the unfiltered browse grid: the search row (the card +
// its H3 stacking key — the ONE wire shape, `discover-search-row.ts`) plus the
// signals the client-side sort over the ranked set needs. Search and the tag
// filter no longer read anything here: they run in SQL (`/api/discover/search`).
export interface DiscoverBrowserItem extends DiscoverSearchRow {
  /** When the card was added to the library (ms epoch); 0 if unknown. */
  createdAt: number;
  /** Last chat activity for this character (ms epoch); 0 = never used. */
  lastUsedAt: number;
  /** Distinct lifetime chatters — the "Most popular" sort key; 0 if never used. */
  popularity: number;
  /** Community reactions on the character — the "Most loved" sort key. */
  reactions: number;
  /** Chats started from this character — the "Most chats" sort key. */
  chatStarted: number;
  /** Position in the global trending ranking; absent when not trending. Leads
   *  the "Recommended" sort. */
  trendingRank?: number;
}

interface Props {
  items: DiscoverBrowserItem[];
  /** Popular tags shown as one-tap suggestion chips and zero-state doorways. */
  suggestions: string[];
  /** Initial filter from the URL (?tag=), so shared/refreshed links land filtered. */
  initialTag?: string | null;
  /** Initial search from the URL (?q=). */
  initialQuery?: string;
  /** Parsed from `?sort=` by the page — the grid's order is URL state too, so a
   *  ranked view can be linked to and survives a reload. */
  initialSort?: SortKey;
  /** Page 0 of the search the URL asked for (`?q=` / `?tag=`), rendered by the
   *  server — so a shared link paints its results on SSR with no flash. Absent
   *  when the page rendered unfiltered. */
  initialResults?: DiscoverSearchPage;
  /** "Jump back in" — the viewer's resumable chats, shown above the toolbar in
   *  the unfiltered browse view only. Null/absent when logged out or brand new. */
  resumeRow?: React.ReactNode;
  /** Today's spotlight card id — the 2×2 lead cell of the browse grid. */
  spotlightId?: string | null;
}

/** The search URL for a filter state: `q` settled + normalised, `tag` as the
 *  chip spelled it, `sort` only off the default (the page's own URL rule). */
function searchUrlFor(query: string, tag: string | null, sort: SortKey): string {
  let url = withParam(DISCOVER_SEARCH_API, "q", query || null);
  url = withParam(url, "tag", tag);
  return withParam(url, "sort", sort === DEFAULT_DISCOVER_SORT ? null : sort);
}

/**
 * The interactive shell around Discover: "Jump back in", then a sticky search +
 * sort bar, then one ranked grid. Two paths over it:
 *   • BROWSE (no filter): the whole catalog passed in, sorted client-side over
 *     the ranked set, led by today's spotlight — unchanged.
 *   • FILTERED (a query or a chip): one `usePagedQuery` list from
 *     `/api/discover/search`, where q + tag + sort + page are ONE request over
 *     EVERY live character; a change to any of them restarts at page 0 (the
 *     URL is the SWR key). The rows the browser holds are never an input.
 * Filtering happens IN PLACE — nothing navigates; the URL mirrors the state.
 */
export function DiscoverBrowser({
  items,
  suggestions,
  initialTag = null,
  initialQuery = "",
  initialSort = DEFAULT_DISCOVER_SORT,
  initialResults,
  resumeRow = null,
  spotlightId = null,
}: Props) {
  const router = useRouter();
  const coarse = useCoarsePointer();
  // Sort comes from the SAME hook as the tag and the query: one owner for all
  // three means a tag toggle can't rebuild the URL without the sort on it.
  const {
    query,
    activeTag,
    sort,
    setSort,
    filtering,
    commit,
    toggleTag,
    pickTag,
    clearText,
    clear,
  } = useDiscoverFilters({ initialTag, initialQuery, initialSort });

  const filterApi = React.useMemo(
    () => ({ activeTag, toggleTag }),
    [activeTag, toggleTag]
  );

  // Sort once; the browse grid shares this ordering with the spotlight pin.
  const sorted = React.useMemo(() => {
    // The comparator comes from the ONE sort registry (discover-rank.ts), which
    // also owns the labels the toolbar renders — so a new sort can't ship with a
    // label but no ordering, or vice versa.
    const compare = sortComparator(sort);
    const rankable = (it: DiscoverBrowserItem): RankableCard => ({
      name: it.card.name,
      trendingRank: it.trendingRank,
      popularity: it.popularity,
      reactions: it.reactions,
      chatStarted: it.chatStarted,
      createdAt: it.createdAt,
      lastUsedAt: it.lastUsedAt,
    });
    return items.slice().sort((a, b) => compare(rankable(a), rankable(b)));
  }, [items, sort]);

  // The browse grid leads with today's spotlight wherever the sort would
  // otherwise have put it — it's the daily editorial moment, so it owns the
  // top-left 2×2 cell. Filtered results are left alone (see DiscoverFeed).
  const browse = React.useMemo(() => {
    const i = spotlightId ? sorted.findIndex((it) => it.card.id === spotlightId) : -1;
    if (i <= 0) return sorted; // absent, or already first
    const pinned = sorted[i];
    return pinned ? [pinned, ...sorted.slice(0, i), ...sorted.slice(i + 1)] : sorted;
  }, [sorted, spotlightId]);

  // The REQUEST is debounced, never the keystroke: the input stays controlled
  // through `query`; the server is asked once typing settles.
  const settledQuery = normalizeQuery(useDebouncedValue(query, SEARCH_DEBOUNCE_MS));
  // No request until a filter has settled: a first keystroke flips `filtering`
  // at once, but the debounced query is still "" for a beat — asking the server
  // for "everything" then would be a wasted page nobody renders.
  const settled = settledQuery !== "" || activeTag !== null;
  const searchUrl = filtering && settled ? searchUrlFor(settledQuery, activeTag, sort) : null;
  const initialUrl = searchUrlFor(normalizeQuery(initialQuery), initialTag, initialSort);
  const results = usePagedQuery(searchUrl, DiscoverSearchPageSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (row) => row.card.id,
    // The server's page answers only the filter it rendered.
    first: initialResults && searchUrl === initialUrl ? initialResults : undefined,
  });

  // "Surprise me": jump straight into a random character — the one-tap rabbit
  // hole. Over a filter it pulls from the rows LOADED so far (the pages held,
  // not the whole result set — the server has the rest); otherwise it roams the
  // whole catalog.
  const loadedRows = results.rows;
  const surprise = React.useCallback(() => {
    const pool: readonly DiscoverSearchRow[] = filtering && loadedRows.length ? loadedRows : sorted;
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (!pick) return;
    router.push(pick.card.href);
  }, [filtering, loadedRows, sorted, router]);

  // A failed FIRST page is its own state (rule 13) — never the "No characters
  // match" zero state, and never the previous filter's rows (`stale`).
  const failed = results.error !== undefined && (results.stale || results.rows.length === 0);

  return (
    <DiscoverFilterContext.Provider value={filterApi}>
      <div className="space-y-6">
        {/* Re-engagement leads the page — but only while browsing: once a chip
            or a query is active the grid is answering a question, so the row
            collapses out of the way (same rule the spotlight follows). */}
        {!filtering ? resumeRow : null}
        <DiscoverToolbar
          query={query}
          onSearchChange={(v) => commit(activeTag, v)}
          onClearText={clearText}
          searchCount={items.length}
          coarse={coarse}
          sort={sort}
          onSortChange={setSort}
          onSurprise={surprise}
        />

        <DiscoverFeed
          filtering={filtering}
          results={failed ? [] : results.rows}
          total={results.total}
          // Nothing to show yet: the filter has not settled, or page 0 is in flight.
          loading={filtering && (!settled || results.isLoading || (results.stale && !failed))}
          failed={failed}
          onRetry={results.refresh}
          onMore={results.more}
          loadingMore={results.loadingMore}
          moreFailed={results.error !== undefined && !failed}
          visible={browse}
          query={query}
          activeTag={activeTag}
          suggestions={suggestions}
          onPick={pickTag}
          onClear={clear}
          spotlightId={spotlightId}
        />
      </div>
    </DiscoverFilterContext.Provider>
  );
}
