// The ideas shelf's ordering + filtering — PURE, so it is testable and
// client-safe. `/ideas` already holds the user's whole shelf in one payload
// (70+ rows for a heavy creator), so every filter, search and sort here is a
// `.filter()`/`.sort()` over rows the page has — no round-trip while typing.
// Same shape as `chat/chat-list-arrange.ts`, same `search-terms` vocabulary.
//
// The sort STATE lives in the URL (`?sort=`, defaults omitted)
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

// No filter, on purpose (owner call 2026-09-26): a "has a cast" split read as a
// draft state that does not exist — an idea is saved when typed, a cast is born
// on Create — and building/stalled are already pills on the row and are rare
// enough that a filter over them would mostly show an empty list. "Biggest
// cast" is the sort that separates built ideas from bare ones.

/** A query param is user input: unknown → the default, never an empty list the
 *  viewer cannot explain. */
export function parseIdeaSort(raw: string | null | undefined): IdeaSort {
  return IDEA_SORTS.find((s) => s === raw) ?? DEFAULT_IDEA_SORT;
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

/**
 * The rows to render: search → sort. The search runs over the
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
    .filter(
      (r) =>
        terms.length === 0 ||
        matchesAllTerms(applyTemplating(r.text, "{{char}}", userName).toLowerCase(), terms),
    )
    .sort(comparator(view.sort));
}
