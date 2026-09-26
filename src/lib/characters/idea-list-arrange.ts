// The ideas shelf's ordering + filtering — PURE, so it is testable and
// client-safe. `/ideas` already holds the user's whole shelf in one payload
// (70+ rows for a heavy creator), so every filter, search and sort here is a
// `.filter()`/`.sort()` over rows the page has — no round-trip while typing.
// Same shape as `chat/chat-list-arrange.ts`, same `search-terms` vocabulary.
//
// The filter/sort STATE lives in the URL (`?show=`/`?sort=`, defaults omitted)
// via `history.replaceState` — the my-images convention. The search text does
// NOT: it is the user's own sentence fragments, and a private shelf is exactly
// where they should not be written into browser history.

import { applyTemplating } from "@/lib/prompts/templating";
import { matchesAllTerms, searchTerms } from "@/lib/search-terms";
import { assertNever } from "@/lib/utils";

/** The `?sort=` values. */
export const IDEA_SORTS = ["newest", "opened", "cast"] as const;
export type IdeaSort = (typeof IDEA_SORTS)[number];
export const DEFAULT_IDEA_SORT: IdeaSort = "newest";
export const IDEA_SORT_PARAM = "sort";
export const IDEA_SORT_LABELS: Record<IdeaSort, string> = {
  newest: "Newest",
  opened: "Recently opened",
  cast: "Biggest cast",
};

/** The `?show=` values — the one split a user ACTS on differently: a cast you
 *  open, a bare idea you deal suggestions on. Stalled/building are pills, not
 *  filters (rare, and already loud on the row). */
export const IDEA_FILTERS = ["all", "cast", "none"] as const;
export type IdeaFilter = (typeof IDEA_FILTERS)[number];
export const DEFAULT_IDEA_FILTER: IdeaFilter = "all";
export const IDEA_FILTER_PARAM = "show";
export const IDEA_FILTER_LABELS: Record<IdeaFilter, string> = {
  all: "All ideas",
  cast: "With a cast",
  none: "No cast yet",
};

/** A query param is user input: unknown → the default, never an empty list the
 *  viewer cannot explain. */
export function parseIdeaSort(raw: string | null | undefined): IdeaSort {
  return IDEA_SORTS.find((s) => s === raw) ?? DEFAULT_IDEA_SORT;
}
export function parseIdeaFilter(raw: string | null | undefined): IdeaFilter {
  return IDEA_FILTERS.find((f) => f === raw) ?? DEFAULT_IDEA_FILTER;
}

/** The fields the arrangement reads — `CreatorIdeaWire` satisfies it
 *  structurally, so this module never imports the wire schema. */
export interface IdeaListItem {
  text: string;
  createdAt: number;
  lastOpenedAt: number;
  castCount: number;
}

export interface IdeaListView {
  q: string;
  sort: IdeaSort;
  filter: IdeaFilter;
}

/** Newest first — the tie-break under every other sort. */
const byNewest = (a: IdeaListItem, b: IdeaListItem) => b.createdAt - a.createdAt;

function comparator(sort: IdeaSort): (a: IdeaListItem, b: IdeaListItem) => number {
  switch (sort) {
    case "newest":
      return byNewest;
    case "opened":
      return (a, b) => b.lastOpenedAt - a.lastOpenedAt || byNewest(a, b);
    case "cast":
      return (a, b) => b.castCount - a.castCount || byNewest(a, b);
    default:
      return assertNever(sort);
  }
}

function passesFilter(row: IdeaListItem, filter: IdeaFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "cast":
      return row.castCount > 0;
    case "none":
      return row.castCount === 0;
    default:
      return assertNever(filter);
  }
}

/**
 * The rows to render: filter → search → sort. The search runs over the
 * sentence AS DISPLAYED (`{{user}}` resolved to `userName`, hygiene rule 3),
 * so typing the name you see on the row finds the row.
 */
export function arrangeIdeas<T extends IdeaListItem>(
  rows: readonly T[],
  view: IdeaListView,
  userName: string,
): T[] {
  const terms = searchTerms(view.q);
  return rows
    .filter((r) => passesFilter(r, view.filter))
    .filter(
      (r) =>
        terms.length === 0 ||
        matchesAllTerms(applyTemplating(r.text, "{{char}}", userName).toLowerCase(), terms),
    )
    .sort(comparator(view.sort));
}
