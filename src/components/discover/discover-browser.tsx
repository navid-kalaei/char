"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { useNsfwGate } from "@/lib/hooks/use-nsfw-gate";
import { useDiscoverFilters } from "@/lib/hooks/use-discover-filters";
import {
  DEFAULT_DISCOVER_SORT,
  sortComparator,
  type RankableCard,
} from "@/lib/discover/discover-rank";
import { type DiscoverCardData } from "./discover-card";
import { DiscoverFilterContext } from "./discover-filter-context";
import { DiscoverFeed } from "./discover-feed";
import { DiscoverToolbar, type SortKey } from "./discover-toolbar";

// One catalog entry: the pre-resolved card plus the metadata the client needs
// to search, filter, and sort without round-tripping to the server.
export interface DiscoverBrowserItem {
  card: DiscoverCardData;
  /** Lowercased trait + tag keywords — drives chip filtering and free-text match. */
  keywords: string[];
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
  /** Marked NSFW — shown in the feed/search only with the After Dark toggle on. */
  nsfw: boolean;
  /** The catalog public id this card is a remix OF (H3) — what the grid groups a
   *  co-ranking family by. Absent for originals. */
  remixOfId?: string;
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
  /** "Jump back in" — the viewer's resumable chats, shown above the toolbar in
   *  the unfiltered browse view only. Null/absent when logged out or brand new. */
  resumeRow?: React.ReactNode;
  /** Today's spotlight card id — the 2×2 lead cell of the browse grid. */
  spotlightId?: string | null;
}

// The reserved NSFW tag (mirrors NSFW_TAG in characters.ts). When the gate is
// open, this becomes the lead chip — the doorway to the After Dark set.
const NSFW_TAG = "nsfw";

/**
 * The interactive shell around Discover: "Jump back in", then a sticky search +
 * sort bar with the curated-view and tag chips, then one ranked grid. Filtering
 * happens IN PLACE — a chip or a query collapses the resume row and narrows the
 * same grid (with a helpful zero state), it never navigates. Search/filter/sort
 * all run client-side over the catalog passed in, so the rabbit hole stays
 * instant.
 */
export function DiscoverBrowser({
  items,
  suggestions,
  initialTag = null,
  initialQuery = "",
  initialSort = DEFAULT_DISCOVER_SORT,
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

  // After Dark preference. `hasNsfw` is the server's permission signal: the
  // page strips every NSFW card from the payload until the per-visit consent
  // cookie is set (see page.tsx hideNsfw), so an empty NSFW set means "not
  // consented yet OR none exist". `showNsfw` is a separate client *preference*
  // (the toggle, persisted in localStorage); the effective unlock is the AND of
  // the two so a stale localStorage flag never surfaces After Dark affordances
  // the server already excluded.
  const hasNsfw = React.useMemo(() => items.some((i) => i.nsfw), [items]);
  const { showNsfw, nsfwUnlocked, toggleNsfw } = useNsfwGate({ hasNsfw });

  // Closing the gate while filtered on nsfw would strand the user on an empty
  // result (the nsfw cards just vanished) — clear the filter back to browse.
  React.useEffect(() => {
    if (!nsfwUnlocked && activeTag?.toLowerCase() === NSFW_TAG) clear();
  }, [nsfwUnlocked, activeTag, clear]);

  const needle = query.trim().toLowerCase();
  const tag = activeTag?.toLowerCase() ?? null;

  const filterApi = React.useMemo(
    () => ({ activeTag, toggleTag }),
    [activeTag, toggleTag]
  );

  // Sort once; the browse grid and the filtered results share this ordering so
  // a card never jumps position when a search narrows the set.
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

  // The NSFW gate is the base layer: until it's passed, NSFW cards are absent
  // from the feed, search results, and "Surprise me" alike.
  const visible = React.useMemo(
    () => (nsfwUnlocked ? sorted : sorted.filter((it) => !it.nsfw)),
    [sorted, nsfwUnlocked]
  );

  // The browse grid leads with today's spotlight wherever the sort would
  // otherwise have put it — it's the daily editorial moment, so it owns the
  // top-left 2×2 cell. Filtered results are left alone (see DiscoverFeed).
  const browse = React.useMemo(() => {
    const i = spotlightId ? visible.findIndex((it) => it.card.id === spotlightId) : -1;
    if (i <= 0) return visible; // absent, or already first
    const pinned = visible[i];
    return pinned ? [pinned, ...visible.slice(0, i), ...visible.slice(i + 1)] : visible;
  }, [visible, spotlightId]);

  // With the gate open, surface `nsfw` as the FIRST suggestion chip — the lead
  // search doorway — ahead of the server's SFW popular tags.
  const displaySuggestions = React.useMemo(
    () =>
      nsfwUnlocked
        ? [NSFW_TAG, ...suggestions.filter((s) => s.toLowerCase() !== NSFW_TAG)]
        : suggestions,
    [nsfwUnlocked, suggestions]
  );

  const results = React.useMemo(() => {
    if (!filtering) return visible;
    return visible.filter((it) => {
      if (tag && !it.keywords.includes(tag)) return false;
      if (needle) {
        const matches =
          it.card.name.toLowerCase().includes(needle) ||
          it.card.blurb.toLowerCase().includes(needle) ||
          it.keywords.some((k) => k.includes(needle));
        if (!matches) return false;
      }
      return true;
    });
  }, [visible, filtering, tag, needle]);

  // "Surprise me": jump straight into a random character — the one-tap rabbit
  // hole. Pulls from the currently-visible set, so it respects an active filter
  // ("surprise me, but make it sci-fi") and otherwise roams the whole catalog.
  const surprise = React.useCallback(() => {
    const pool = results.length ? results : visible;
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (!pick) return;
    router.push(pick.card.href);
  }, [results, visible, router]);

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
          hasNsfw={hasNsfw}
          showNsfw={showNsfw}
          onToggleNsfw={toggleNsfw}
          suggestions={displaySuggestions}
          tag={tag}
          nsfwTag={NSFW_TAG}
          onToggleTag={toggleTag}
          filtering={filtering}
          onClear={clear}
        />

        <DiscoverFeed
          filtering={filtering}
          results={results}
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
