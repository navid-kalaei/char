"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Moon, Search, Shuffle, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { DiscoverCard, type DiscoverCardData } from "./discover-card";
import { DiscoverRow } from "./discover-row";
import { DiscoverFilterContext } from "./discover-filter-context";
import { AgeGateModal } from "./age-gate-modal";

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
  /** Marked NSFW — hidden from the feed/search until the age gate is passed. */
  nsfw: boolean;
}

type SortKey = "recent" | "popular" | "newest" | "az";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "recent", label: "Recently used" },
  { key: "popular", label: "Most popular" },
  { key: "newest", label: "Newest" },
  { key: "az", label: "A–Z" },
];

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
  /** Logged-out visitor who hasn't answered the age check yet — show the
   *  first-visit modal. The server has already withheld NSFW cards from this
   *  payload, so the catalog is SFW until they confirm 18+ (which refreshes). */
  needsAgeConfirm?: boolean;
}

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

// NSFW gate persistence. localStorage (not user settings) because Discover also
// serves logged-out visitors, and the age confirmation is a soft client gate.
const SHOW_NSFW_KEY = "char:show-nsfw";
const AGE_KEY = "char:age-confirmed-18";
// The age-gate answer, mirrored into a cookie the SSR layer reads to decide
// whether NSFW cards are sent at all (see page.tsx hideNsfw). Cookie (not just
// localStorage) so the server can act on it before rendering.
const AGE_COOKIE = "char_age";
const AGE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year
function setAgeCookie(value: "adult" | "minor") {
  try {
    document.cookie = `${AGE_COOKIE}=${value}; path=/; max-age=${AGE_COOKIE_MAX_AGE}; samesite=lax`;
  } catch {
    /* cookies disabled — the modal will simply ask again next visit */
  }
}
// The reserved NSFW tag (mirrors NSFW_TAG in characters.ts). When the gate is
// open, this becomes the lead search doorway + the "After dark" shelf.
const NSFW_TAG = "nsfw";
const NSFW_SHELF_CAP = 16;

/** The catalog URL for a given filter state — "/" when nothing is active. */
function urlFor(tag: string | null, query: string): string {
  const sp = new URLSearchParams();
  if (tag) sp.set("tag", tag);
  if (query.trim()) sp.set("q", query.trim());
  const s = sp.toString();
  return s ? `/?${s}` : "/";
}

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
  needsAgeConfirm = false,
}: Props) {
  const router = useRouter();
  const coarse = useCoarsePointer();
  const [query, setQuery] = React.useState(initialQuery);
  const [activeTag, setActiveTag] = React.useState<string | null>(initialTag);
  const [sort, setSort] = React.useState<SortKey>(defaultSort);

  // NSFW gate. `hasNsfw` is the server's permission signal: the page strips every
  // NSFW card from the payload for viewers who aren't allowed them (logged-in
  // non-adults — see page.tsx hideNsfw), so an empty NSFW set means "not allowed
  // OR none exist". `showNsfw` is a separate client *preference* (the toggle,
  // persisted in localStorage). They must never drift: the preference is only
  // honored within what the server permitted, so the effective unlock is the AND
  // of the two. This prevents a stale localStorage flag (set on this browser by an
  // adult/logged-out session) from surfacing After Dark affordances to a viewer
  // the server already excluded.
  const hasNsfw = React.useMemo(() => items.some((i) => i.nsfw), [items]);
  const [showNsfw, setShowNsfw] = React.useState(false);
  const [ageOpen, setAgeOpen] = React.useState(false);
  const nsfwUnlocked = showNsfw && hasNsfw;

  // Hydrate the toggle from localStorage after mount (SSR renders it off). Only
  // when the server actually sent NSFW content — otherwise a leftover flag would
  // light up dead After Dark UI (chip/shelf) for a viewer with nothing to show.
  React.useEffect(() => {
    if (
      hasNsfw &&
      typeof window !== "undefined" &&
      window.localStorage.getItem(SHOW_NSFW_KEY) === "1"
    ) {
      setShowNsfw(true);
    }
  }, [hasNsfw]);

  const setShowNsfwPersisted = React.useCallback((next: boolean) => {
    setShowNsfw(next);
    try {
      window.localStorage.setItem(SHOW_NSFW_KEY, next ? "1" : "0");
    } catch {
      /* private mode / storage disabled — toggle still works for this session */
    }
  }, []);

  // Turning NSFW on the first time triggers the one-time age confirmation;
  // once confirmed (persisted) it toggles immediately. Turning off is free.
  const requestToggleNsfw = React.useCallback(() => {
    if (showNsfw) {
      setShowNsfwPersisted(false);
      return;
    }
    const confirmed =
      typeof window !== "undefined" && window.localStorage.getItem(AGE_KEY) === "1";
    if (confirmed) setShowNsfwPersisted(true);
    else setAgeOpen(true);
  }, [showNsfw, setShowNsfwPersisted]);

  const confirmAge = React.useCallback(() => {
    try {
      window.localStorage.setItem(AGE_KEY, "1");
    } catch {
      /* ignore */
    }
    setShowNsfwPersisted(true);
    setAgeOpen(false);
  }, [setShowNsfwPersisted]);

  // First-visit age check (logged-out only). Mounted client-side so it animates
  // in and never causes an SSR/CSR mismatch. Closing without answering leaves the
  // catalog SFW and re-asks next visit — we never record a non-answer as adult.
  const [ageGateOpen, setAgeGateOpen] = React.useState(false);
  React.useEffect(() => {
    if (needsAgeConfirm) setAgeGateOpen(true);
  }, [needsAgeConfirm]);

  const onAgeAdult = React.useCallback(() => {
    setAgeCookie("adult");
    // Mirror into the client gate so the After Dark toggle starts unlocked and
    // never re-prompts, then refresh so the server re-renders WITH the NSFW cards
    // it withheld while we were unconfirmed.
    try {
      window.localStorage.setItem(AGE_KEY, "1");
    } catch {
      /* ignore */
    }
    setShowNsfwPersisted(true);
    setAgeGateOpen(false);
    router.refresh();
  }, [router, setShowNsfwPersisted]);

  const onAgeMinor = React.useCallback(() => {
    setAgeCookie("minor");
    setAgeGateOpen(false);
    // Nothing to reveal — the payload is already SFW-only.
  }, []);

  const onAgeDismiss = React.useCallback(() => setAgeGateOpen(false), []);

  // Refs mirror the live filter so the history-aware handlers read current
  // values (never a stale closure) and can decide push-vs-replace correctly.
  const activeTagRef = React.useRef(activeTag);
  const queryRef = React.useRef(query);
  const filteringRef = React.useRef(Boolean(initialTag || initialQuery.trim()));
  // Did *we* push a filter entry this session? Governs whether clearing pops it.
  const pushedRef = React.useRef(false);

  // Commit a filter change: update state, mirror it into the URL, and steer
  // history so Back behaves. The first step from browse → filtering PUSHES one
  // entry (Back returns to browse); refining an existing filter (switching tags,
  // typing) REPLACES it, so Back is never buried under one entry per keystroke.
  // Clearing pops the entry we pushed so Back and Clear agree.
  const commit = React.useCallback((nextTag: string | null, nextQuery: string) => {
    const willFilter = Boolean(nextTag || nextQuery.trim());
    const wasFiltering = filteringRef.current;

    setActiveTag(nextTag);
    setQuery(nextQuery);
    activeTagRef.current = nextTag;
    queryRef.current = nextQuery;
    filteringRef.current = willFilter;

    if (typeof window === "undefined") return;
    if (willFilter && !wasFiltering) {
      window.history.pushState(null, "", urlFor(nextTag, nextQuery));
      pushedRef.current = true;
    } else if (willFilter) {
      window.history.replaceState(null, "", urlFor(nextTag, nextQuery));
    } else if (pushedRef.current) {
      // We own the pushed entry — pop it so Back and Clear both land on the same
      // clean browse view (the popstate handler restores browse state).
      pushedRef.current = false;
      window.history.back();
    } else {
      window.history.replaceState(null, "", "/");
    }
  }, []);

  const toggleTag = React.useCallback(
    (t: string) => {
      const cur = activeTagRef.current;
      const next = cur && cur.toLowerCase() === t.toLowerCase() ? null : t;
      commit(next, queryRef.current);
    },
    [commit]
  );

  // Picking from the zero state is an escape hatch: drop the dead query and jump
  // straight to the chosen tag rather than ANDing it onto a no-match search.
  const pickTag = React.useCallback((t: string) => commit(t, ""), [commit]);
  const clearText = React.useCallback(() => commit(activeTagRef.current, ""), [commit]);
  const clear = React.useCallback(() => commit(null, ""), [commit]);

  // Closing the gate while filtered on nsfw would strand the user on an empty
  // result (the nsfw cards just vanished) — clear the filter back to browse.
  React.useEffect(() => {
    if (!nsfwUnlocked && activeTag?.toLowerCase() === NSFW_TAG) clear();
  }, [nsfwUnlocked, activeTag, clear]);

  // Browser Back/Forward (and the entry popped by a clear): re-derive the filter
  // from the URL. This is the only path that changes state WITHOUT writing
  // history — which is what lets Back actually go back instead of leaving the page.
  React.useEffect(() => {
    function onPop() {
      const sp = new URLSearchParams(window.location.search);
      const t = sp.get("tag");
      const q = sp.get("q") ?? "";
      setActiveTag(t);
      setQuery(q);
      activeTagRef.current = t;
      queryRef.current = q;
      const nowFiltering = Boolean(t || q.trim());
      filteringRef.current = nowFiltering;
      if (!nowFiltering) pushedRef.current = false;
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const needle = query.trim().toLowerCase();
  const tag = activeTag?.toLowerCase() ?? null;
  const filtering = needle.length > 0 || tag !== null;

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
    router.push(pick.card.href);
  }, [results, visible, router]);

  return (
    <DiscoverFilterContext.Provider value={filterApi}>
      <div className="space-y-8">
        {/* Sticky search + sort bar. Bleeds to the container edges (1rem
            gutters below lg, 2rem at lg) and sits just under the h-14 nav. */}
        <div className="sticky top-14 z-30 -mx-4 border-b border-border/60 bg-background/85 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/65 lg:-mx-8 lg:px-8">
          {/* Mobile: search gets its own full-width row, controls below — so
              the input isn't crushed to "Sear" next to the sort + buttons.
              sm+: everything back on one wrapping row (desktop unchanged). */}
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative w-full min-w-0 sm:w-auto sm:flex-1 sm:min-w-[240px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => commit(activeTag, e.target.value)}
                placeholder={
                  coarse
                    ? "Search characters…"
                    : `Search ${items.length} characters — try “detective”, “space”, “cozy”…`
                }
                aria-label="Search characters"
                className="pl-9 pr-9"
              />
              {query ? (
                <button
                  type="button"
                  onClick={clearText}
                  aria-label="Clear search text"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              ) : null}
            </div>
            {/* Controls share the second mobile row; sort grows to fill the
                space the icon buttons leave. */}
            <div className="flex items-center gap-3">
            <Select
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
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
              onClick={surprise}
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
                onClick={requestToggleNsfw}
                aria-pressed={showNsfw}
                className={cn(
                  "group/dark h-10 gap-2 transition-all",
                  showNsfw
                    ? "border-transparent bg-gradient-to-r from-[hsl(var(--ad-from))] to-[hsl(var(--ad-to))] text-white shadow-[0_4px_16px_-4px_hsl(var(--ad-to)/0.5)] hover:brightness-110 hover:text-white"
                    : "border-[hsl(var(--ad-to)/0.4)] bg-[hsl(var(--ad-to)/0.06)] text-[hsl(var(--ad-to))] hover:border-[hsl(var(--ad-to)/0.7)] hover:bg-[hsl(var(--ad-to)/0.15)] hover:text-[hsl(var(--ad-to))]"
                )}
                title={showNsfw ? "Back to safe-for-work" : "Step into After Dark (18+)"}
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

          {displaySuggestions.length ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Popular:</span>
              {displaySuggestions.map((s) => {
                const on = tag === s.toLowerCase();
                const isNsfwChip = s.toLowerCase() === NSFW_TAG;
                return (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleTag(s)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                      isNsfwChip
                        ? on
                          ? "border-transparent bg-gradient-to-r from-[hsl(var(--ad-from))] to-[hsl(var(--ad-to))] text-white shadow-[0_2px_10px_-2px_hsl(var(--ad-to)/0.5)]"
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
                    ) : (
                      s
                    )}
                  </button>
                );
              })}
              {filtering ? (
                <button
                  type="button"
                  onClick={clear}
                  className="ml-1 inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                  Clear
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {filtering ? (
          <FilteredResults
            results={results}
            query={query.trim()}
            activeTag={activeTag}
            suggestions={suggestions}
            onPick={pickTag}
            onClear={clear}
          />
        ) : (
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
                  exploreTag={NSFW_TAG}
                />
              ) : null}
              {children}
              <div className="space-y-4">
                <h3 className="text-sm font-medium text-muted-foreground">
                  All characters
                </h3>
                <Feed items={visible} />
              </div>
            </section>
          </>
        )}
      </div>

      <ConfirmDialog
        open={ageOpen}
        title="🌙 Step into After Dark"
        description="After Dark unlocks our mature (18+) characters. Just confirm you're old enough and dive in."
        confirmLabel="I'm 18+ — let me in"
        cancelLabel="Maybe later"
        onCancel={() => setAgeOpen(false)}
        onConfirm={confirmAge}
      />

      <AgeGateModal
        open={ageGateOpen}
        onAdult={onAgeAdult}
        onMinor={onAgeMinor}
        onDismiss={onAgeDismiss}
      />
    </DiscoverFilterContext.Provider>
  );
}

/** The Discover feed: the full catalog grid with a §8 show-more soft cap.
 *  Renders FEED_INITIAL cards, auto-reveals FEED_STEP more per scroll for the
 *  first FEED_AUTO_STEPS sweeps, then falls back to an explicit show-more
 *  button — frictionless grazing up top, a reachable end of page below. */
function Feed({ items }: { items: DiscoverBrowserItem[] }) {
  const [visible, setVisible] = React.useState(FEED_INITIAL);
  const sentinelRef = React.useRef<HTMLDivElement | null>(null);

  // Hydrate the revealed count after mount (SSR always renders the first
  // page), so back-navigation rebuilds the feed to its previous height.
  React.useEffect(() => {
    try {
      const stored = Number(window.sessionStorage.getItem(FEED_COUNT_KEY));
      if (Number.isFinite(stored) && stored > FEED_INITIAL) setVisible(stored);
    } catch {
      /* private mode / storage disabled — feed still works for this view */
    }
  }, []);

  const reveal = React.useCallback(() => {
    setVisible((v) => {
      const next = v + FEED_STEP;
      try {
        window.sessionStorage.setItem(FEED_COUNT_KEY, String(next));
      } catch {
        /* see above */
      }
      return next;
    });
  }, []);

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
  autoModeRef.current = autoMode;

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
