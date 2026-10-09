// My images' view vocabulary — PURE and client-safe: the `?sort=`/`?subject=`/
// `?status=` values, their labels, and the lenient URL parsers. The page and
// `GET /api/images/library` share them; the sorting and filtering itself runs
// in SQL (`listImagePage`, mobile M-24). It used to be client-side arithmetic
// over the newest 200 images, so anything older was out of reach.
//
// The STATE lives in the URL, the same as `/characters`' `?sort=`: a view
// survives a reload and can be linked into. The page writes the URL with
// `history.replaceState`, so the query updates without re-running the
// force-dynamic server page. See `docs/architecture/ui-url-inventory.md`.
//
// ponytail: no "most reactions" / "most views" sort — views only exist for
// PUBLISHED images (`published_image.view_count`), so on a mostly-private
// library that sort is a published/unpublished split in disguise. Add it when a
// real user has 20+ publications.


/** The `?sort=` values. `az` matches `/characters`' spelling of the same idea —
 *  ONE vocabulary for "sort a library", not a per-page synonym. */
export const IMAGE_SORTS = ["newest", "oldest", "az"] as const;
export type ImageSort = (typeof IMAGE_SORTS)[number];
export const DEFAULT_IMAGE_SORT: ImageSort = "newest";

/** Chip labels for the `?sort=` values. */
export const IMAGE_SORT_LABELS: Record<ImageSort, string> = {
  newest: "Newest",
  oldest: "Oldest",
  az: "A→Z",
};

/** The `?status=` values. */
export const PUBLISHED_FILTERS = ["all", "published", "unpublished"] as const;
export type PublishedFilter = (typeof PUBLISHED_FILTERS)[number];
export const DEFAULT_PUBLISHED_FILTER: PublishedFilter = "all";

/** The three URL keys, named once. */
export const IMAGE_SORT_PARAM = "sort";
export const IMAGE_SUBJECT_PARAM = "subject";
export const IMAGE_STATUS_PARAM = "status";

// ── URL parsing ──────────────────────────────────────────────────────────────
// A query param is user input: an unknown value falls back to the default
// rather than rendering an empty grid the viewer can't explain. Same shape as
// `parseLibrarySort` on /characters.

export function parseImageSort(raw: string | null | undefined): ImageSort {
  return IMAGE_SORTS.find((s) => s === raw) ?? DEFAULT_IMAGE_SORT;
}

export function parsePublishedFilter(raw: string | null | undefined): PublishedFilter {
  return PUBLISHED_FILTERS.find((f) => f === raw) ?? DEFAULT_PUBLISHED_FILTER;
}

/** One subject the viewer has images of: the URL/filter KEY plus its label. */
export interface ImageSubject {
  ref: string;
  name: string;
}
