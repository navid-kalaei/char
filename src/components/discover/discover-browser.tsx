"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Search, Shuffle, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { DiscoverCard, type DiscoverCardData } from "./discover-card";
import { DiscoverFilterContext } from "./discover-filter-context";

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
}

type SortKey = "recent" | "newest" | "az";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "recent", label: "Recently used" },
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
  /** Hero + themed rows, rendered only in the unfiltered browse view. */
  children: React.ReactNode;
}

// The full catalog ("All characters") is the Discover feed, so it gets the
// §8 soft cap: render a tidy first page, reveal the rest on demand — no
// "end of page" wall, no lost state. Continue / Your characters / themed rows
// stay finite and uncapped (they're already short, curated shelves).
const FEED_INITIAL = 24;
const FEED_STEP = 24;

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
  children,
}: Props) {
  const router = useRouter();
  const [query, setQuery] = React.useState(initialQuery);
  const [activeTag, setActiveTag] = React.useState<string | null>(initialTag);
  const [sort, setSort] = React.useState<SortKey>("recent");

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
      if (sort === "newest")
        return b.createdAt - a.createdAt || a.card.name.localeCompare(b.card.name);
      // recent: characters you've used float up (most-recent first); the rest
      // fall back to alphabetical so the long tail stays stable.
      return b.lastUsedAt - a.lastUsedAt || a.card.name.localeCompare(b.card.name);
    });
    return arr;
  }, [items, sort]);

  const results = React.useMemo(() => {
    if (!filtering) return sorted;
    return sorted.filter((it) => {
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
  }, [sorted, filtering, tag, needle]);

  // "Surprise me": jump straight into a random character — the one-tap rabbit
  // hole. Pulls from the currently-visible set, so it respects an active filter
  // ("surprise me, but make it sci-fi") and otherwise roams the whole catalog.
  const surprise = React.useCallback(() => {
    const pool = results.length ? results : items;
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    router.push(pick.card.href);
  }, [results, items, router]);

  return (
    <DiscoverFilterContext.Provider value={filterApi}>
      <div className="space-y-8">
        {/* Sticky search + sort bar. Bleeds to the container edges (1rem
            gutters below lg, 2rem at lg) and sits just under the h-14 nav. */}
        <div className="sticky top-14 z-30 -mx-4 border-b border-border/60 bg-background/85 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/65 lg:-mx-8 lg:px-8">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-0 flex-1 sm:min-w-[240px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => commit(activeTag, e.target.value)}
                placeholder={`Search ${items.length} characters — try “detective”, “space”, “cozy”…`}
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
            <Select
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              aria-label="Sort characters"
              className="h-10 w-auto min-w-0 sm:min-w-[150px]"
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
          </div>

          {suggestions.length ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Popular:</span>
              {suggestions.map((s) => {
                const on = tag === s.toLowerCase();
                return (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleTag(s)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                      on
                        ? "border-primary/60 bg-primary/20 text-primary"
                        : "border-border bg-muted/40 text-muted-foreground hover:border-primary/40 hover:text-foreground"
                    )}
                  >
                    {s}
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
              {children}
              <div className="space-y-4">
                <h3 className="text-sm font-medium text-muted-foreground">
                  All characters
                </h3>
                <Feed items={sorted} />
              </div>
            </section>
          </>
        )}
      </div>
    </DiscoverFilterContext.Provider>
  );
}

/** The Discover feed: the full catalog grid with a §8 show-more soft cap.
 *  Renders FEED_INITIAL cards, then reveals FEED_STEP more per click — so the
 *  initial page stays short and there's no hard "end of page" to stop on. */
function Feed({ items }: { items: DiscoverBrowserItem[] }) {
  const [visible, setVisible] = React.useState(FEED_INITIAL);
  const shown = items.slice(0, visible);
  const remaining = items.length - shown.length;
  return (
    <div className="space-y-6">
      <CardGrid items={shown} />
      {remaining > 0 ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            onClick={() => setVisible((v) => v + FEED_STEP)}
          >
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
