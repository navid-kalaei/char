"use client";

import * as React from "react";
import { Moon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSessionStorage } from "usehooks-ts";
import { DiscoverCard, type DiscoverCardData } from "./discover-card";
import { DiscoverRow } from "./discover-row";
import type { DiscoverBrowserItem } from "./discover-browser";

// The full catalog ("All characters") is the Discover feed, so it gets the
// §8 soft cap: render a tidy first page, reveal the rest on demand — no
// "end of page" wall, no lost state. Continue / Your characters / themed rows
// stay finite and uncapped (they're already short, curated shelves).
const FEED_INITIAL = 24;
const FEED_STEP = 24;
// The first reveals happen automatically as the visitor scrolls (the whole
// catalog is already client-side, so a reveal is instant — no spinner, no
// fetch). After FEED_AUTO_STEPS the explicit button takes over, so the footer
// stays reachable within a couple of screens instead of running away forever.
const FEED_AUTO_STEPS = 2;
// Revealed-count persistence (sessionStorage): navigating into a character and
// coming back remounts Feed at FEED_INITIAL while Next restores the old scroll
// position — restoring the count keeps the feed at its previous height.
const FEED_COUNT_KEY = "char:discover-feed-count";

/**
 * Discover's two render modes: a focused result grid when a filter is active,
 * else the server-rendered hero/rows plus the sortable full-catalog feed. Pure
 * presentation — all filter/gate state is owned by the parent orchestrator.
 */
export function DiscoverFeed({
  filtering,
  results,
  visible,
  query,
  activeTag,
  suggestions,
  onPick,
  onClear,
  personalSections,
  children,
  nsfwUnlocked,
  nsfwShelf,
  nsfwExploreTag,
}: {
  filtering: boolean;
  results: DiscoverBrowserItem[];
  visible: DiscoverBrowserItem[];
  query: string;
  activeTag: string | null;
  suggestions: string[];
  onPick: (tag: string) => void;
  onClear: () => void;
  personalSections: React.ReactNode;
  children: React.ReactNode;
  nsfwUnlocked: boolean;
  nsfwShelf: DiscoverCardData[];
  nsfwExploreTag: string;
}) {
  if (filtering) {
    return (
      <FilteredResults
        results={results}
        query={query.trim()}
        activeTag={activeTag}
        suggestions={suggestions}
        onPick={onPick}
        onClear={onClear}
      />
    );
  }

  return (
    <>
      {personalSections}
      <section className="space-y-6">
        {/* Only a separator when the viewer has their own shelves above —
            it marks the hand-off to the public feed. Logged out there's
            nothing to separate from, so the hero just leads. */}
        {personalSections ? (
          <h2 className="text-lg font-semibold tracking-tight">Discover</h2>
        ) : null}
        {/* Gate open → lead with the explicit NSFW shelf so the unlock is
            unmistakable and one tap from the full rabbit hole. */}
        {nsfwUnlocked && nsfwShelf.length ? (
          <DiscoverRow
            icon={<Moon className="h-4 w-4 fill-current text-[hsl(var(--ad-to))]" />}
            title="After Dark"
            items={nsfwShelf}
            exploreTag={nsfwExploreTag}
          />
        ) : null}
        {children}
        <div className="space-y-4">
          <h3 className="text-sm font-medium text-muted-foreground">All characters</h3>
          <Feed items={visible} />
        </div>
      </section>
    </>
  );
}

/** The Discover feed: the full catalog grid with a §8 show-more soft cap.
 *  Renders FEED_INITIAL cards, auto-reveals FEED_STEP more per scroll for the
 *  first FEED_AUTO_STEPS sweeps, then falls back to an explicit show-more
 *  button — frictionless grazing up top, a reachable end of page below. */
function Feed({ items }: { items: DiscoverBrowserItem[] }) {
  const sentinelRef = React.useRef<HTMLDivElement | null>(null);

  // The revealed count lives in sessionStorage so back-navigation rebuilds the
  // feed to its previous height. Backed by usehooks-ts useSessionStorage with
  // `initializeWithValue: false`, so SSR + first client render show the first
  // page ("" → FEED_INITIAL), then the stored count is read after hydration.
  const [storedCount, setStoredCount] = useSessionStorage(FEED_COUNT_KEY, "", {
    serializer: (v) => v,
    deserializer: (v) => v,
    initializeWithValue: false,
  });
  const parsedCount = Number(storedCount);
  const visible =
    Number.isFinite(parsedCount) && parsedCount > FEED_INITIAL ? parsedCount : FEED_INITIAL;

  const reveal = React.useCallback(() => {
    // Bump via the functional updater so the callback stays referentially stable
    // (it's an IntersectionObserver-effect dependency).
    setStoredCount((prev) => {
      const cur = Number(prev);
      const base = Number.isFinite(cur) && cur > FEED_INITIAL ? cur : FEED_INITIAL;
      return String(base + FEED_STEP);
    });
  }, [setStoredCount]);

  const shown = items.slice(0, visible);
  const remaining = items.length - shown.length;
  // Auto-reveal applies to the first FEED_AUTO_STEPS steps past the initial
  // page. Derived from the count (not a separate counter) so a restored deep
  // count lands straight in button mode instead of re-arming auto-load.
  const autoMode =
    remaining > 0 && visible < FEED_INITIAL + FEED_AUTO_STEPS * FEED_STEP;
  // Read by the observer callback, which can fire after a state update has
  // already left auto mode (e.g. the restored count arrives while a callback
  // is queued) — the ref keeps such stale firings from over-revealing.
  const autoModeRef = React.useRef(autoMode);
  React.useEffect(() => {
    autoModeRef.current = autoMode;
  });

  React.useEffect(() => {
    if (!autoMode) return;
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (autoModeRef.current && entries.some((e) => e.isIntersecting)) reveal();
      },
      // Start revealing a viewport-ish ahead of the end, so the visitor never
      // actually sees the feed run out while auto-load is on.
      { rootMargin: "600px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [autoMode, reveal]);

  return (
    <div className="space-y-6">
      <CardGrid items={shown} />
      {autoMode ? (
        <div ref={sentinelRef} aria-hidden className="h-px" />
      ) : remaining > 0 ? (
        <div className="flex justify-center">
          <Button variant="outline" onClick={reveal}>
            Show {Math.min(remaining, FEED_STEP)} more
            <span className="ml-1.5 text-muted-foreground">({remaining} left)</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function CardGrid({ items }: { items: DiscoverBrowserItem[] }) {
  return (
    <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {items.map((it, i) => (
        <li
          key={it.card.id}
          // Stagger within a sweep, capped so deep cards don't lag the page.
          style={{ animationDelay: `${Math.min(i * 35, 350)}ms` }}
          className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 motion-reduce:animate-none"
        >
          <DiscoverCard {...it.card} />
        </li>
      ))}
    </ul>
  );
}

function FilteredResults({
  results,
  query,
  activeTag,
  suggestions,
  onPick,
  onClear,
}: {
  results: DiscoverBrowserItem[];
  query: string;
  activeTag: string | null;
  suggestions: string[];
  onPick: (tag: string) => void;
  onClear: () => void;
}) {
  const label =
    activeTag && query
      ? `${activeTag} · “${query}”`
      : activeTag
        ? activeTag
        : `“${query}”`;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">
          {results.length} {results.length === 1 ? "result" : "results"} for {label}
        </h2>
        <button
          type="button"
          onClick={onClear}
          className="text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          ← Back to browse
        </button>
      </div>
      {results.length ? (
        <CardGrid items={results} />
      ) : (
        <ZeroState
          term={activeTag || query}
          activeTag={activeTag}
          suggestions={suggestions}
          onPick={onPick}
          onClear={onClear}
        />
      )}
    </section>
  );
}

function ZeroState({
  term,
  activeTag,
  suggestions,
  onPick,
  onClear,
}: {
  term: string;
  activeTag: string | null;
  suggestions: string[];
  onPick: (tag: string) => void;
  onClear: () => void;
}) {
  const alts = suggestions
    .filter((s) => s.toLowerCase() !== activeTag?.toLowerCase())
    .slice(0, 6);

  return (
    <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
      <p className="text-sm text-muted-foreground">
        No characters match{" "}
        <span className="font-medium text-foreground">“{term}”</span> yet.
      </p>
      {alts.length ? (
        <>
          <p className="mt-1 text-sm text-muted-foreground">Try one of these instead:</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {alts.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onPick(s)}
                className="rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
              >
                {s}
              </button>
            ))}
          </div>
        </>
      ) : null}
      <div className="mt-5">
        <Button variant="outline" size="sm" onClick={onClear}>
          Clear search
        </Button>
      </div>
    </div>
  );
}
