"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useSessionStorage } from "usehooks-ts";
import { stackFamilies } from "@/lib/discover/discover-rank";
import type { DiscoverSearchRow } from "@/lib/discover/discover-search-row";
import { ShowMore } from "@/components/show-more";
import { DiscoverCard } from "./discover-card";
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

/** The server-paged result list's states, as the orchestrator derives them
 *  from `usePagedQuery` — the feed only renders them. */
export interface FilteredListState {
  /** The rows held so far (page 0 … the last page asked for). */
  results: DiscoverSearchRow[];
  /** The server's count over the whole predicate — "N results". */
  total: number;
  /** Nothing to show yet: the filter has not settled or page 0 is in flight. */
  loading: boolean;
  /** Page 0 failed — its own state, never the zero state (rule 13). */
  failed: boolean;
  onRetry: () => void;
  onMore: () => void;
  loadingMore: boolean;
  /** A LATER page failed; the rows held stay and "Show more" is the retry. */
  moreFailed: boolean;
}

/**
 * Discover's two render modes over ONE ranked grid: a focused result set when a
 * filter is active, else the full catalog led by today's spotlight tile. There
 * are no themed shelves — every section that used to sit here is a chip in the
 * toolbar above, filtering this same grid in place. Pure presentation; all
 * filter/gate state is owned by the parent orchestrator.
 */
export function DiscoverFeed({
  filtering,
  visible,
  query,
  activeTag,
  suggestions,
  onPick,
  onClear,
  spotlightId,
  ...list
}: FilteredListState & {
  filtering: boolean;
  visible: DiscoverBrowserItem[];
  query: string;
  activeTag: string | null;
  suggestions: string[];
  onPick: (tag: string) => void;
  onClear: () => void;
  /** Today's spotlight card — rendered as the 2×2 lead cell of the browse grid.
   *  Filtered results get no spotlight (the grid is answering a question). */
  spotlightId: string | null;
}) {
  if (filtering) {
    return (
      <FilteredResults
        {...list}
        query={query.trim()}
        activeTag={activeTag}
        suggestions={suggestions}
        onPick={onPick}
        onClear={onClear}
      />
    );
  }

  return <Feed items={visible} spotlightId={spotlightId} />;
}

/** The Discover feed: the full catalog grid with a §8 show-more soft cap.
 *  Renders FEED_INITIAL cards, auto-reveals FEED_STEP more per scroll for the
 *  first FEED_AUTO_STEPS sweeps, then falls back to an explicit show-more
 *  button — frictionless grazing up top, a reachable end of page below. */
function Feed({
  items,
  spotlightId,
}: {
  items: DiscoverBrowserItem[];
  spotlightId: string | null;
}) {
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
      <CardGrid items={shown} spotlightId={spotlightId} />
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

/** The grid: 3-up on phones, up to 6-up on a wide desktop, with the spotlight
 *  (when present) taking a 2×2 block of it. Every auto row is one card tall, so
 *  the spanned cell lines up with two rows of ordinary tiles exactly.
 *
 *  A remix family that co-ranks here collapses to ONE cell (H3): the best-ranked
 *  member holds the slot and the rest are a "+N variants" tap away, so a popular
 *  character and its lookalikes can't flood a row and bury everything else. */
function CardGrid({
  items,
  spotlightId = null,
}: {
  /** A browse item or a search row — the card and its stacking key are all
   *  the grid reads, and the browse item EXTENDS the search row. */
  items: DiscoverSearchRow[];
  spotlightId?: string | null;
}) {
  // Which family faces are expanded. Keyed by the face's id, so a re-sort or a
  // filter simply drops the ones that are no longer on screen.
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(new Set());
  const stacks = React.useMemo(
    () =>
      stackFamilies(
        items.map((it) => ({ id: it.card.id, remixOfId: it.remixOfId, item: it })),
      ),
    [items],
  );

  let index = 0;
  return (
    // Below lg: fixed steps sized so a card's NAME fits — two per row on a
    // phone (three left ~94px of text and names read "Gia…", "A.": M-8), then
    // three and four. lg+ switches to auto-fill at ~200px per card.
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-cards">
      {stacks.flatMap((stack) => {
        const face = stack.face.item;
        const open = expanded.has(face.card.id);
        const cells = [face, ...(open ? stack.variants.map((v) => v.item) : [])];
        return cells.map((it, within) => {
          const spotlight = it.card.id === spotlightId;
          const i = index++;
          return (
            <li
              key={it.card.id}
              // Stagger within a sweep, capped so deep cards don't lag the page.
              style={{ animationDelay: `${Math.min(i * 35, 350)}ms` }}
              className={cn(
                "animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 motion-reduce:animate-none",
                spotlight && "col-span-2 row-span-2"
              )}
            >
              <DiscoverCard
                {...it.card}
                spotlight={spotlight}
                variants={within === 0 ? stack.variants.length : 0}
                variantsExpanded={open}
                onToggleVariants={() =>
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(face.card.id)) next.add(face.card.id);
                    return next;
                  })
                }
              />
            </li>
          );
        });
      })}
    </ul>
  );
}

/**
 * The filtered view over the server-paged list. Four states, in precedence:
 * couldn't load (its own state, with the retry — never read as "no match"),
 * loading (no verdict yet — never the zero state either), no match (the zero
 * state's doorways), results (+ "Show more", which is also a later page's
 * retry).
 */
function FilteredResults({
  results,
  total,
  loading,
  failed,
  onRetry,
  onMore,
  loadingMore,
  moreFailed,
  query,
  activeTag,
  suggestions,
  onPick,
  onClear,
}: FilteredListState & {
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
  const heading = failed
    ? `Results for ${label}`
    : loading
      ? `Searching for ${label}…`
      : `${total} ${total === 1 ? "result" : "results"} for ${label}`;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 aria-live="polite" className="text-lg font-semibold tracking-tight">
          {heading}
        </h2>
        <button
          type="button"
          onClick={onClear}
          className="text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          ← Back to browse
        </button>
      </div>
      {failed ? (
        <div role="alert" className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="text-sm text-muted-foreground">
            Couldn’t load results. Check your connection and try again.
          </p>
          <div className="mt-5">
            <Button variant="outline" size="sm" onClick={onRetry}>
              Try again
            </Button>
          </div>
        </div>
      ) : loading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Searching…</p>
      ) : results.length ? (
        <>
          <CardGrid items={results} />
          <ShowMore
            shown={results.length}
            total={total}
            onMore={onMore}
            loading={loadingMore}
            failed={moreFailed}
          />
        </>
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
