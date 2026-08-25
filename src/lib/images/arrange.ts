// My-images ordering + filtering — PURE, so it is testable and client-safe.
//
// The ARRANGING is client-side arithmetic, not a query: `listUserImages` already
// returns the viewer's whole library in one shot (IMAGE_LIST_LIMIT = 200, no
// pagination), so every sort and filter here is a `.sort()` over data the page
// already holds. No round-trip, no index, no new SWR key.
//
// The STATE still lives in the URL (`?sort=`/`?subject=`/`?status=`), the same
// as `/characters`' `?sort=`: a view of the data survives a reload and can be
// linked into. The two are not in tension — the page writes the URL with
// `history.replaceState`, so the query updates without re-running the
// force-dynamic server page. See `docs/architecture/ui-url-inventory.md`.
//
// ponytail: no "most reactions" / "most views" sort — views only exist for
// PUBLISHED images (`published_image.view_count`), so on a mostly-private
// library that sort is a published/unpublished split in disguise. Add it when a
// real user has 20+ publications. No timeframe filters either: they earn their
// place on a ranked feed over a large corpus (`/i`), not on a list of ≤200
// items whose end you can already scroll to.

import { assertNever } from "@/lib/utils";
import type { GeneratedImageView } from "@/lib/validators";

/** The `?sort=` values. `az` matches `/characters`' spelling of the same idea —
 *  ONE vocabulary for "sort a library", not a per-page synonym. */
export const IMAGE_SORTS = ["newest", "oldest", "az"] as const;
export type ImageSort = (typeof IMAGE_SORTS)[number];
export const DEFAULT_IMAGE_SORT: ImageSort = "newest";

/** Chip labels and the grid header's order caption, single-sourced so the two
 *  can't drift into saying different things about the same list. */
export const IMAGE_SORT_LABELS: Record<ImageSort, string> = {
  newest: "Newest",
  oldest: "Oldest",
  az: "A→Z",
};
export const IMAGE_SORT_CAPTIONS: Record<ImageSort, string> = {
  newest: "newest first",
  oldest: "oldest first",
  az: "by character",
};

/** The `?status=` values. */
export const PUBLISHED_FILTERS = ["all", "published", "unpublished"] as const;
export type PublishedFilter = (typeof PUBLISHED_FILTERS)[number];
export const DEFAULT_PUBLISHED_FILTER: PublishedFilter = "all";

/** The three URL keys, named once. */
export const IMAGE_SORT_PARAM = "sort";
export const IMAGE_SUBJECT_PARAM = "subject";
export const IMAGE_STATUS_PARAM = "status";

export interface ImageFilters {
  /** A `subjectRef` to keep, or null for every subject. */
  subject: string | null;
  published: PublishedFilter;
}

export const NO_IMAGE_FILTERS: ImageFilters = {
  subject: null,
  published: DEFAULT_PUBLISHED_FILTER,
};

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

/**
 * The distinct subjects present, A→Z by name — the character select's whole
 * source of truth, so an option can never name a subject with nothing behind it.
 *
 * Keyed by REF, not name: two characters can share a name, and the URL carries
 * the ref (a name in the query string would put the viewer's own content into
 * browser history on a page whose point is that it is private).
 */
export function imageSubjects(images: readonly GeneratedImageView[]): ImageSubject[] {
  const byRef = new Map<string, string>();
  for (const img of images) {
    if (img.subjectRef !== null && img.subjectName !== null) byRef.set(img.subjectRef, img.subjectName);
  }
  return [...byRef]
    .map(([ref, name]) => ({ ref, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.ref.localeCompare(b.ref));
}

function matchesPublished(image: GeneratedImageView, filter: PublishedFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "published":
      return image.published !== null;
    case "unpublished":
      return image.published === null;
    default:
      return assertNever(filter);
  }
}

const newestFirst = (a: GeneratedImageView, b: GeneratedImageView) => b.createdAt - a.createdAt;

/** Filter, then order. Returns a NEW array — the caller's list (SWR's cache
 *  object) is never mutated. */
export function arrangeImages(
  images: readonly GeneratedImageView[],
  sort: ImageSort,
  filters: ImageFilters,
): GeneratedImageView[] {
  const kept = images.filter(
    (img) =>
      (filters.subject === null || img.subjectRef === filters.subject) &&
      matchesPublished(img, filters.published),
  );
  switch (sort) {
    case "newest":
      return kept.sort(newestFirst);
    case "oldest":
      return kept.sort((a, b) => a.createdAt - b.createdAt);
    case "az":
      // A subject-less image (its character was deleted) sorts LAST rather than
      // under an empty name, and each subject's own images stay newest-first.
      return kept.sort(
        (a, b) =>
          (a.subjectName === null ? 1 : 0) - (b.subjectName === null ? 1 : 0) ||
          (a.subjectName ?? "").localeCompare(b.subjectName ?? "") ||
          newestFirst(a, b),
      );
    default:
      return assertNever(sort);
  }
}
