"use client";

import useSWRInfinite from "swr/infinite";
import type { ZodType } from "zod";
import { apiGet } from "@/lib/api-client";
import { withParam } from "@/lib/url-params";

export interface Page<T> {
  items: T[];
  total: number;
}

/**
 * A "Show more" list paged on the SERVER (mobile M-24). Page i is
 * `url` + `offset=i × pageSize`; `more()` fetches the next page and appends it.
 * `first` seeds page 0 from the server render, so the first page never costs a
 * client fetch. Put something in `url` that changes when the server re-renders
 * (a render stamp) and every refresh starts clean from page 0, instead of
 * showing a row the refresh just deleted.
 *
 * Rows are de-duplicated by `keyOf`: offset paging repeats a row when one is
 * added above it between two pages.
 */
export function usePagedQuery<P extends Page<unknown>>(
  url: string | null,
  schema: ZodType<P>,
  opts: { pageSize: number; keyOf: (row: P["items"][number]) => string; first?: P },
) {
  const { data, error, size, setSize, isLoading, isValidating, mutate } = useSWRInfinite<P, Error>(
    (i: number, prev: P | null) =>
      url === null || (prev !== null && prev.items.length === 0)
        ? null
        : withParam(url, "offset", String(i * opts.pageSize)),
    (key: string) => apiGet(key, schema),
    {
      fallbackData: opts.first ? [opts.first] : undefined,
      revalidateOnMount: !opts.first,
      revalidateFirstPage: false,
      revalidateOnFocus: false,
      // A new `url` (another filter) keeps showing the old rows until its first
      // page lands, instead of flashing an empty list.
      keepPreviousData: true,
    },
  );
  const pages = data ?? [];
  const seen = new Set<string>();
  const rows: P["items"][number][] = pages.flatMap((p) => p.items).filter((row) => {
    const k = opts.keyOf(row);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return {
    rows,
    total: pages.at(-1)?.total ?? 0,
    /** Page 0 as received — for whatever a route returns beside the rows. */
    head: pages[0],
    /** The first page has not arrived yet (client-seeded lists only). */
    isLoading: isLoading && pages.length === 0,
    /** A page past the ones held is in flight. */
    loadingMore: isValidating && size > pages.length,
    error,
    /**
     * The CURRENT filter's first page failed and `rows` are the PREVIOUS
     * filter's, kept by `keepPreviousData` so a switch never flashes empty.
     * Render the error, not those rows. Derived from SWR's shape: a new key
     * resets `size` to 1 while the previous pages are still handed back, so an
     * error with no more pages asked than held can only be a first-page
     * failure; a later page's failure always has `size > pages.length`.
     */
    stale: error !== undefined && size <= pages.length,
    // One past the pages we HOLD, not `size + 1`: after a failed page this
    // retries that page instead of skipping it.
    more: () => void setSize(pages.length + 1),
    /** Re-read every page held. */
    refresh: () => void mutate(),
  };
}
