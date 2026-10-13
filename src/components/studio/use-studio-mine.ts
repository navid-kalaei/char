"use client";

// The viewer's OWN characters as a server list (`GET /api/characters?shape=studio`
// — the /characters library's query, searched, ordered and paged in SQL). The
// pages render only a bounded first slice (`loadPickerCharacters`); a search,
// "View all" and "Show more" read the rest here. ONE hook for the in-room
// picker and the home finder, so their states can't drift.

import { studioPickerCharactersApi } from "@/lib/api-urls";
import { usePagedQuery } from "@/lib/hooks/use-paged-query";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { StudioPickerPageSchema, type StudioPickerPage } from "@/lib/studio/studio-schema";

export function useStudioMine({
  active,
  q,
  first,
}: {
  /** Fetch at all — false keeps the list on `first` with no request. */
  active: boolean;
  /** The SETTLED query (debounced + `normalizeQuery`'d); "" = no search. A new
   *  q is a new key: it restarts at page 0, and SWR never lets an older key's
   *  response land on it. */
  q: string;
  /** The server-rendered first rows in the studio order + the library count;
   *  they stand in for the unsearched list until its first page lands. */
  first: StudioPickerPage;
}) {
  const paged = usePagedQuery(active ? studioPickerCharactersApi({ q }) : null, StudioPickerPageSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (row) => row.ref,
  });
  // A failed FIRST page is its own state (rule 13) — never the previous
  // query's rows (`stale`), never "no match".
  const failed = active && paged.error !== undefined && (paged.stale || paged.rows.length === 0);
  // Inactive = `first`, never rows `keepPreviousData` held from a search.
  const standIn = !active || (q === "" && paged.rows.length === 0 && !failed);
  return {
    rows: standIn ? first.items : paged.rows,
    total: standIn ? first.total : paged.total,
    failed,
    /** The current query's first page is in flight with nothing to show yet. */
    pending: active && !standIn && paged.isLoading,
    /** A LATER page failed: the rows held stay; "Show more" is the retry. */
    moreFailed: active && paged.error !== undefined && !failed,
    loadingMore: paged.loadingMore,
    more: paged.more,
    refresh: paged.refresh,
  };
}
export type StudioMineList = ReturnType<typeof useStudioMine>;
