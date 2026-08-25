"use client";

import * as React from "react";
import { Clock, Flame, Heart, Moon, ScrollText, Search, Shuffle, Sparkles, Star, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  DISCOVER_SORTS,
  VIEW_ENGAGING,
  VIEW_LOVED,
  VIEW_NEW,
  VIEW_STAFF_PICKS,
  VIEW_STORIES,
  VIEW_TRENDING,
  sortLabel,
  type SortKey,
} from "@/lib/discover/discover-rank";

export type { SortKey };

// The curated views get an icon so they read as sections-turned-chips rather
// than as more tags. Keyed by the same lowercased label the filter matches on,
// single-sourced from discover-rank — an unknown chip simply renders bare.
const VIEW_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  [VIEW_TRENDING.toLowerCase()]: Flame,
  [VIEW_NEW.toLowerCase()]: Sparkles,
  [VIEW_LOVED.toLowerCase()]: Heart,
  [VIEW_STAFF_PICKS.toLowerCase()]: Star,
  [VIEW_ENGAGING.toLowerCase()]: Clock,
  [VIEW_STORIES.toLowerCase()]: ScrollText,
};

// The After Dark gradient fill — shared by the toggle button and the nsfw chip
// so the (fragile) CSS-var color stops live in exactly one place. Defined as the
// `bg-after-dark` @utility in globals.css (an inline `from-[…] to-[…]` arbitrary
// gradient over `var(--ad-from/to)` breaks Tailwind v4's CSS generation).
const AD_GRADIENT = "bg-after-dark";

/**
 * The sticky search + sort bar above Discover: free-text search, sort select,
 * "Surprise me", the After Dark (NSFW) toggle, and the suggestion/trait chips.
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
  hasNsfw,
  showNsfw,
  onToggleNsfw,
  suggestions,
  tag,
  nsfwTag,
  onToggleTag,
  filtering,
  onClear,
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
  hasNsfw: boolean;
  showNsfw: boolean;
  onToggleNsfw: () => void;
  /** Suggestion/trait chips to render (nsfw leads the list when unlocked). */
  suggestions: string[];
  /** The active tag, already lowercased; null when none. */
  tag: string | null;
  /** The reserved NSFW tag, so the nsfw chip can render its After Dark styling. */
  nsfwTag: string;
  onToggleTag: (tag: string) => void;
  filtering: boolean;
  onClear: () => void;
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
          >
            <Shuffle className="h-4 w-4 transition-transform group-hover/surprise:rotate-12" />
            <span className="hidden sm:inline">Surprise me</span>
          </Button>
          {hasNsfw ? (
            <Button
              type="button"
              variant="outline"
              onClick={onToggleNsfw}
              aria-pressed={showNsfw}
              data-attr="discover:after-dark"
              className={cn(
                "group/dark h-10 gap-2 transition-all",
                showNsfw
                  ? `border-transparent ${AD_GRADIENT} text-white shadow-[0_4px_16px_-4px_hsl(var(--ad-to)/0.5)] hover:brightness-110 hover:text-white`
                  : "border-ad-accent/40 bg-ad-accent/6 text-ad-accent hover:border-ad-accent/70 hover:bg-ad-accent/15 hover:text-ad-accent"
              )}
              title={showNsfw ? "Hide After Dark — browse safe-for-work" : "Show After Dark"}
            >
              <Moon
                className={cn(
                  "h-4 w-4 transition-transform group-hover/dark:-rotate-12",
                  showNsfw && "fill-current"
                )}
              />
              <span className="hidden sm:inline">After Dark</span>
            </Button>
          ) : null}
        </div>
      </div>

      {suggestions.length ? (
        // One-tap rabbit holes: the curated views first, then segments + popular
        // tags. Below sm the row scrolls sideways (the clipped edge signals
        // more) instead of wrapping the toolbar to three lines tall.
        <div className="-mx-4 mt-3 flex items-center gap-2 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
          {suggestions.map((s) => {
            const on = tag === s.toLowerCase();
            const isNsfwChip = s.toLowerCase() === nsfwTag;
            const ViewIcon = VIEW_ICONS[s.toLowerCase()];
            return (
              <button
                key={s}
                type="button"
                aria-pressed={on}
                onClick={() => onToggleTag(s)}
                data-attr={`discover:chip:${s.toLowerCase()}`}
                className={cn(
                  "shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  isNsfwChip
                    ? on
                      ? `border-transparent ${AD_GRADIENT} text-white shadow-[0_2px_10px_-2px_hsl(var(--ad-to)/0.5)]`
                      : "border-ad-accent/40 bg-ad-accent/10 text-ad-accent hover:bg-ad-accent/20 hover:text-ad-accent"
                    : on
                      ? "border-primary/60 bg-primary/20 text-primary"
                      : "border-border bg-muted/40 text-muted-foreground hover:border-primary/40 hover:text-foreground"
                )}
              >
                {isNsfwChip ? (
                  <span className="inline-flex items-center gap-1">
                    <Moon className="h-3 w-3 fill-current" />
                    After Dark
                  </span>
                ) : ViewIcon ? (
                  <span className="inline-flex items-center gap-1">
                    <ViewIcon className="h-3 w-3" />
                    {s}
                  </span>
                ) : (
                  s
                )}
              </button>
            );
          })}
          {filtering ? (
            <button
              type="button"
              onClick={onClear}
              data-attr="discover:clear-filters"
              className="ml-1 inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <X className="h-3 w-3" />
              Clear
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
