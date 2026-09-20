// Chat-history ordering + filtering — PURE, so it is testable and client-safe.
//
// The ARRANGING is client-side arithmetic, not a query: `/chats` already holds
// the user's whole history in one payload, so every sort, window and search here
// is a `.sort()`/`.filter()` over rows the page has. No round-trip while typing.
// (`/s` runs the SAME vocabulary server-side — its corpus is the platform's, not
// one user's — through `listPublishedChats`; both share `search-terms` and
// `timeframe` so "what matches" and "what Past week means" are one definition.)
//
// The view/sort/window STATE lives in the URL (`?view=`/`?sort=`/`?time=`,
// defaults omitted), written with `history.replaceState` — the my-images
// convention. The search text deliberately does NOT: it is the user's own
// content, and a private history list is exactly where it should not be
// written into browser history.

import { matchesAllTerms, searchTerms } from "@/lib/search-terms";
import { timeframeCutoff, type Timeframe } from "@/lib/timeframe";
import { assertNever } from "@/lib/utils";

/** The `?sort=` values. */
export const CHAT_SORTS = ["recent", "oldest", "messages", "character"] as const;
export type ChatSort = (typeof CHAT_SORTS)[number];
export const DEFAULT_CHAT_SORT: ChatSort = "recent";
export const CHAT_SORT_PARAM = "sort";

export const CHAT_SORT_LABELS: Record<ChatSort, string> = {
  recent: "Recent activity",
  oldest: "Oldest activity",
  messages: "Most messages",
  character: "Character A–Z",
};

/** A query param is user input: unknown → the default view, never an empty list
 *  the viewer cannot explain. */
export function parseChatSort(raw: string | null | undefined): ChatSort {
  return CHAT_SORTS.find((s) => s === raw) ?? DEFAULT_CHAT_SORT;
}

/**
 * The states a chat can be in — TABS on the page, not filters. A chat is
 * exactly one of them, so the counts partition the list (Gmail's Inbox /
 * Drafts / Archive shape). Search, sort and the window then narrow WITHIN a
 * view. This replaced two independent "show empty drafts" / "show archived"
 * checkboxes that lived on a second row under the search box: their four
 * combinations were never useful, and hiding a state behind a checkbox hid the
 * counts too.
 *
 *  - `conversations` — live chats with at least one message (the default).
 *  - `drafts`        — live chats nobody wrote in (opening a character makes one).
 *  - `archived`      — archived chats, empty or not.
 */
export const CHAT_VIEWS = ["conversations", "drafts", "archived"] as const;
export type ChatView = (typeof CHAT_VIEWS)[number];
export const DEFAULT_CHAT_VIEW: ChatView = "conversations";
export const CHAT_VIEW_PARAM = "view";

export const CHAT_VIEW_LABELS: Record<ChatView, string> = {
  conversations: "Conversations",
  drafts: "Drafts",
  archived: "Archived",
};

export function parseChatView(raw: string | null | undefined): ChatView {
  return CHAT_VIEWS.find((v) => v === raw) ?? DEFAULT_CHAT_VIEW;
}

/** The fields the arrangement reads — `ChatRow` satisfies it structurally, so
 *  this module never imports from the page that owns the row type. */
export interface ChatListItem {
  characterName: string;
  title: string;
  preview: string;
  messageCount: number;
  /** Last real activity, epoch ms. */
  activityAt: number;
  isEmpty: boolean;
  archived: boolean;
}

export interface ChatListView {
  q: string;
  sort: ChatSort;
  /** Keep chats active within this window. */
  time: Timeframe;
  view: ChatView;
}

/** Which view a row belongs to — every row belongs to exactly one. */
export function chatViewOf(row: Pick<ChatListItem, "archived" | "isEmpty">): ChatView {
  if (row.archived) return "archived";
  return row.isEmpty ? "drafts" : "conversations";
}

/** Per-view totals for the tab counts. Deliberately UNFILTERED — a search does
 *  not change how many drafts you have, and a count that moved as you typed
 *  would read as the list losing rows. */
export function chatViewCounts(rows: readonly ChatListItem[]): Record<ChatView, number> {
  const counts: Record<ChatView, number> = { conversations: 0, drafts: 0, archived: 0 };
  for (const r of rows) counts[chatViewOf(r)] += 1;
  return counts;
}

/** Recency, newest first — the tie-break under every other sort. */
const byRecent = (a: ChatListItem, b: ChatListItem) => b.activityAt - a.activityAt;

function comparator(sort: ChatSort): (a: ChatListItem, b: ChatListItem) => number {
  switch (sort) {
    case "recent":
      return byRecent;
    case "oldest":
      return (a, b) => a.activityAt - b.activityAt;
    case "messages":
      return (a, b) => b.messageCount - a.messageCount || byRecent(a, b);
    case "character":
      return (a, b) =>
        a.characterName.localeCompare(b.characterName, undefined, { sensitivity: "base" }) ||
        byRecent(a, b);
    default:
      return assertNever(sort);
  }
}

/**
 * The rows to render: view → time window → search → sort.
 * `now` is a PARAMETER (the server's request time, passed down as a prop), not
 * `Date.now()`: a client list calling the clock during render would filter
 * differently on the server and on hydration at a window's edge.
 */
export function arrangeChats<T extends ChatListItem>(
  rows: readonly T[],
  view: ChatListView,
  now: number,
): T[] {
  const cutoff = timeframeCutoff(view.time, now);
  const terms = searchTerms(view.q);
  return rows
    .filter((r) => chatViewOf(r) === view.view)
    .filter((r) => (cutoff === null ? true : r.activityAt >= cutoff))
    .filter(
      (r) =>
        terms.length === 0 ||
        matchesAllTerms(`${r.characterName}\n${r.title}\n${r.preview}`.toLowerCase(), terms),
    )
    .sort(comparator(view.sort));
}
