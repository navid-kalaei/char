"use client";

import * as React from "react";
import { Search, Shuffle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { blurOnEnter } from "@/lib/utils";
import { Select } from "@/components/ui/select";
import { DISCOVER_SORTS, sortLabel, type SortKey } from "@/lib/discover/discover-rank";

export type { SortKey };

/**
 * The sticky search + sort bar above Discover: free-text search, sort select,
 * and "Surprise me".
 * Pure presentation — every piece of state and every handler is owned by
 * DiscoverBrowser and passed in.
 */
export function DiscoverToolbar({
  query,
  onSearchChange,
  onClearText,
  searchCount,
  coarse,
  sort,
  onSortChange,
  onSurprise,
}: {
  query: string;
  onSearchChange: (value: string) => void;
  onClearText: () => void;
  /** Catalog size, for the desktop placeholder hint. */
  searchCount: number;
  coarse: boolean;
  sort: SortKey;
  onSortChange: (sort: SortKey) => void;
  onSurprise: () => void;
}) {
  return (
    // Sticky search + sort bar. Bleeds to the container edges (1rem gutters
    // below lg, 2rem at lg). Sticks at top-0: the nav is a sidebar now, so
    // nothing sits above it in the scroll flow.
    <div className="sticky top-0 z-30 -mx-4 border-b border-border/60 bg-background/85 px-4 py-3 backdrop-blur-sm supports-backdrop-filter:bg-background/65 lg:-mx-8 lg:px-8">
      {/* Mobile: search gets its own full-width row, controls below — so the
          input isn't crushed to "Sear" next to the sort + buttons. sm+:
          everything back on one wrapping row (desktop unchanged). */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative w-full min-w-0 sm:w-auto sm:flex-1 sm:min-w-[240px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={
              coarse
                ? "Search characters…"
                : `Search ${searchCount} characters — try “detective”, “space”, “cozy”…`
            }
            aria-label="Search characters"
            enterKeyHint="search"
            onKeyDown={blurOnEnter}
            autoComplete="off"
            spellCheck={false}
            data-attr="discover:search"
            className="pl-9 pr-9"
          />
          {query ? (
            <button
              type="button"
              onClick={onClearText}
              aria-label="Clear search text"
              data-attr="discover:clear-search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
        {/* Controls share the second mobile row; sort grows to fill the space
            the icon buttons leave. */}
        <div className="flex items-center gap-3">
          <Select
            value={sort}
            onChange={(e) => onSortChange(e.target.value as SortKey)}
            aria-label="Sort characters"
            data-attr="discover:sort"
            className="h-10 min-w-0 flex-1 sm:w-auto sm:flex-none sm:min-w-[150px]"
          >
            {DISCOVER_SORTS.map((key) => (
              <option key={key} value={key}>
                {sortLabel(key)}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            variant="outline"
            onClick={onSurprise}
            data-attr="discover:surprise-me"
            className="group/surprise h-10 gap-2"
            title="Open a random character"
            // Below sm the label is hidden and the button is icon-only.
            aria-label="Surprise me"
          >
            <Shuffle className="h-4 w-4 transition-transform group-hover/surprise:rotate-12" />
            <span className="hidden sm:inline">Surprise me</span>
          </Button>
        </div>
      </div>

      {/* ponytail: the category chip row (curated views + segments + popular
          tags) was removed 2026-09-12 — restore from git history if wanted.
          Filtered results still offer "← Back to browse". */}
    </div>
  );
}
