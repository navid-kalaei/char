// The /characters grid's sorts — PURE, shared by the page, the paged
// `GET /api/characters` and the client grid (mobile M-24: the sort runs in SQL).

/** Ordered by engagement, newest first. The default (Newest) stays sort-less
 *  so /characters remains the canonical URL. */
export const LIBRARY_SORTS = [
  { key: "newest", label: "Newest" },
  { key: "chatted", label: "Last chatted" },
  { key: "az", label: "A–Z" },
] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number]["key"];
export const DEFAULT_LIBRARY_SORT: LibrarySort = "newest";

/** A query param is user input: an unknown value falls back to the default. */
export function parseLibrarySort(raw: string | null | undefined): LibrarySort {
  return LIBRARY_SORTS.find((s) => s.key === raw)?.key ?? DEFAULT_LIBRARY_SORT;
}
