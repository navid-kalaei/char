"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { useNsfwGate } from "@/lib/hooks/use-nsfw-gate";
import { useDiscoverFilters } from "@/lib/hooks/use-discover-filters";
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
  /** Marked NSFW — shown in the feed/search only with the After Dark toggle on. */
  nsfw: boolean;
}

interface Props {
  items: DiscoverBrowserItem[];
  /** Popular tags shown as one-tap suggestion chips and zero-state doorways. */
  suggestions: string[];
  /** Initial filter from the URL (?tag=), so shared/refreshed links land filtered. */
  initialTag?: string | null;
  /** Initial search from the URL (?q=). */
  initialQuery?: string;
  /** The viewer's own roster (Continue / Your characters strips), shown above
   *  Discover in the unfiltered browse view only. Null/absent when logged out. */
  personalSections?: React.ReactNode;
  /** Initial catalog sort. Logged-out visitors have no chat history (so
   *  "Recently used" collapses to alphabetical) — they default to "popular"
   *  for a proven first impression; signed-in viewers default to "recent". */
  defaultSort?: SortKey;
  /** Hero + themed rows, rendered only in the unfiltered browse view. */
  children: React.ReactNode;
}

// The reserved NSFW tag (mirrors NSFW_TAG in characters.ts). When the gate is
// open, this becomes the lead search doorway + the "After dark" shelf.
const NSFW_TAG = "nsfw";
const NSFW_SHELF_CAP = 16;

/**
 * The interactive shell around Discover: a sticky search + sort bar with
 * suggestion chips (§7) and a trait-chip filter (§4). With no active query or
 * tag it shows the server-rendered hero/rows plus a sortable full catalog;
 * the moment you search or click a chip it collapses to a focused result grid
 * with a helpful zero state. Search/filter/sort all run client-side over the
 * catalog passed in, so the rabbit hole stays instant.
 */
export function DiscoverBrowser({
  items,
  suggestions,
  initialTag = null,
  initialQuery = "",
  personalSections = null,
  defaultSort = "recent",
  children,
}: Props) {
  const router = useRouter();
  const coarse = useCoarsePointer();
  const { query, activeTag, filtering, commit, toggleTag, pickTag, clearText, clear } =
    useDiscoverFilters({ initialTag, initialQuery });
  const [sort, setSort] = React.useState<SortKey>(defaultSort);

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
    const arr = items.slice();
    arr.sort((a, b) => {
      if (sort === "az") return a.card.name.localeCompare(b.card.name);
      if (sort === "popular")
        return b.popularity - a.popularity || a.card.name.localeCompare(b.card.name);
      if (sort === "newest")
        return b.createdAt - a.createdAt || a.card.name.localeCompare(b.card.name);
      // recent: characters you've used float up (most-recent first); the rest
      // fall back to alphabetical so the long tail stays stable.
      return b.lastUsedAt - a.lastUsedAt || a.card.name.localeCompare(b.card.name);
    });
    return arr;
  }, [items, sort]);

  // The NSFW gate is the base layer: until it's passed, NSFW cards are absent
  // from the feed, search results, and "Surprise me" alike.
  const visible = React.useMemo(
    () => (nsfwUnlocked ? sorted : sorted.filter((it) => !it.nsfw)),
    [sorted, nsfwUnlocked]
  );

  // The "After dark" shelf — the explicit NSFW section that appears the moment
  // the gate opens, so the unlock is unmistakable and one tap from the rabbit
  // hole (its "See all" filters the catalog to nsfw via exploreTag below).
  const nsfwShelf = React.useMemo(
    () => sorted.filter((it) => it.nsfw).slice(0, NSFW_SHELF_CAP).map((it) => it.card),
    [sorted]
  );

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
      <div className="space-y-8">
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
          visible={visible}
          query={query}
          activeTag={activeTag}
          suggestions={suggestions}
          onPick={pickTag}
          onClear={clear}
          personalSections={personalSections}
          nsfwUnlocked={nsfwUnlocked}
          nsfwShelf={nsfwShelf}
          nsfwExploreTag={NSFW_TAG}
        >
          {children}
        </DiscoverFeed>
      </div>
    </DiscoverFilterContext.Provider>
  );
}
