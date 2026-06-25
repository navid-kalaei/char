"use client";

import * as React from "react";

/** The catalog URL for a given filter state — "/" when nothing is active. */
function urlFor(tag: string | null, query: string): string {
  const sp = new URLSearchParams();
  if (tag) sp.set("tag", tag);
  if (query.trim()) sp.set("q", query.trim());
  const s = sp.toString();
  return s ? `/?${s}` : "/";
}

export interface DiscoverFilters {
  query: string;
  activeTag: string | null;
  /** True when any tag or non-empty query is active (browse → results switch). */
  filtering: boolean;
  /** Apply an arbitrary tag + query, steering history (push/replace/pop). */
  commit: (tag: string | null, query: string) => void;
  /** Toggle a chip — turns it off if it's the active tag, else selects it. */
  toggleTag: (t: string) => void;
  /** Drop the query and jump straight to a tag (zero-state escape hatch). */
  pickTag: (t: string) => void;
  /** Clear only the free-text, keeping any active tag. */
  clearText: () => void;
  /** Clear everything back to the browse view. */
  clear: () => void;
}

/**
 * Discover's client-side filter state with back-button-aware URL sync. Filters
 * live in `window.history` (not the Next router) because they're soft client
 * state over an already-fetched catalog: the first step browse → filtering
 * PUSHES one entry (Back returns to browse), refining REPLACES it (Back is
 * never buried under one entry per keystroke), and clearing pops the entry we
 * pushed so Back and Clear agree. Back/Forward re-derive state from the URL.
 */
export function useDiscoverFilters({
  initialTag,
  initialQuery,
}: {
  initialTag: string | null;
  initialQuery: string;
}): DiscoverFilters {
  const [query, setQuery] = React.useState(initialQuery);
  const [activeTag, setActiveTag] = React.useState<string | null>(initialTag);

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

  const filtering = query.trim().length > 0 || activeTag !== null;

  return { query, activeTag, filtering, commit, toggleTag, pickTag, clearText, clear };
}
