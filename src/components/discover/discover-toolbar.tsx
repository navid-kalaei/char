"use client";

import * as React from "react";
import { Clock, Flame, Moon, Search, Shuffle, Sparkles, Star, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  VIEW_ENGAGING,
  VIEW_NEW,
  VIEW_STAFF_PICKS,
  VIEW_TRENDING,
} from "@/lib/discover/discover-rank";

export type SortKey = "recommended" | "recent" | "popular" | "newest" | "az";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "recommended", label: "Recommended" },
  { key: "recent", label: "Recently used" },
  { key: "popular", label: "Most popular" },
  { key: "newest", label: "Newest" },
  { key: "az", label: "A–Z" },
];

// The curated views get an icon so they read as sections-turned-chips rather
// than as more tags. Keyed by the same lowercased label the filter matches on,
// single-sourced from discover-rank — an unknown chip simply renders bare.
const VIEW_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  [VIEW_TRENDING.toLowerCase()]: Flame,
  [VIEW_NEW.toLowerCase()]: Sparkles,
  [VIEW_STAFF_PICKS.toLowerCase()]: Star,
  [VIEW_ENGAGING.toLowerCase()]: Clock,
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
            className="pl-9 pr-9"
          />
          {query ? (
            <button
              type="button"
              onClick={onClearText}
              aria-label="Clear search text"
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
            className="h-10 min-w-0 flex-1 sm:w-auto sm:flex-none sm:min-w-[150px]"
          >
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            variant="outline"
            onClick={onSurprise}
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
              className={cn(
                "group/dark h-10 gap-2 transition-all",
                showNsfw
                  ? `border-transparent ${AD_GRADIENT} text-white shadow-[0_4px_16px_-4px_hsl(var(--ad-to)/0.5)] hover:brightness-110 hover:text-white`
                  : "border-[hsl(var(--ad-to)/0.4)] bg-[hsl(var(--ad-to)/0.06)] text-[hsl(var(--ad-to))] hover:border-[hsl(var(--ad-to)/0.7)] hover:bg-[hsl(var(--ad-to)/0.15)] hover:text-[hsl(var(--ad-to))]"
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
                className={cn(
                  "shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  isNsfwChip
                    ? on
                      ? `border-transparent ${AD_GRADIENT} text-white shadow-[0_2px_10px_-2px_hsl(var(--ad-to)/0.5)]`
                      : "border-[hsl(var(--ad-to)/0.4)] bg-[hsl(var(--ad-to)/0.1)] text-[hsl(var(--ad-to))] hover:bg-[hsl(var(--ad-to)/0.2)] hover:text-[hsl(var(--ad-to))]"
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
