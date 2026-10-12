// The /chats vocabulary — the view TABS, the sorts, their URL params and
// labels. PURE and client-safe: the server page, `GET /api/chats`, the
// client list and a node test share one list each.
//
// The arranging itself (view, window, search, sort) runs in SQL over the
// user's whole history (`chat-list-page.ts`, mobile M-24) — it used to be a
// `.sort()`/`.filter()` over every chat shipped to the browser. `/s` runs the
// SAME vocabulary through `listPublishedChats`; both share `search-terms` and
// `timeframe`, so "what matches" and "what Past week means" are one definition.
//
// The view/sort/window STATE lives in the URL (`?view=`/`?sort=`/`?time=`,
// defaults omitted), written with `history.replaceState` — the my-images
// convention. The search text deliberately does NOT: it is the user's own
// content, and a private history list is exactly where it should not be
// written into browser history.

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
