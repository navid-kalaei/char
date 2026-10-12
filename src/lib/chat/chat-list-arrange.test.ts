import { describe, expect, it } from "vitest";
import { MS_PER_DAY } from "@/lib/now";
import {
  CHAT_SORTS,
  CHAT_SORT_LABELS,
  CHAT_VIEWS,
  CHAT_VIEW_LABELS,
  DEFAULT_CHAT_SORT,
  DEFAULT_CHAT_VIEW,
  arrangeChats,
  chatViewCounts,
  chatViewOf,
  parseChatSort,
  parseChatView,
  type ChatListItem,
  type ChatListView,
} from "@/lib/chat/chat-list-arrange";
import { previewFor } from "@/lib/chat/chat-preview";

const NOW = 1_800_000_000_000;
const row = (over: Partial<ChatListItem> & { id: string }): ChatListItem & { id: string } => ({
  characterName: "Astrid",
  title: "New chat",
  preview: "hello there",
  messageCount: 4,
  activityAt: NOW - MS_PER_DAY,
  isEmpty: false,
  archived: false,
  ...over,
});
const view = (over: Partial<ChatListView> = {}): ChatListView => ({
  q: "",
  sort: "recent",
  time: "any",
  view: "conversations",
  ...over,
});
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

const rows = [
  row({ id: "a", characterName: "Zed", messageCount: 2, activityAt: NOW - 1 * MS_PER_DAY }),
  row({ id: "b", characterName: "astrid", messageCount: 30, activityAt: NOW - 10 * MS_PER_DAY }),
  row({ id: "c", characterName: "Mira", messageCount: 30, activityAt: NOW - 40 * MS_PER_DAY }),
  row({ id: "d", characterName: "Bo", messageCount: 9, activityAt: NOW - 400 * MS_PER_DAY }),
  row({ id: "empty", isEmpty: true, messageCount: 0, activityAt: NOW }),
  row({ id: "arch", archived: true, activityAt: NOW - 2 * MS_PER_DAY }),
];

describe("chat list arrangement", () => {
  it("parses sorts and labels every member; unknown → default", () => {
    for (const s of CHAT_SORTS) {
      expect(parseChatSort(s)).toBe(s);
      expect(CHAT_SORT_LABELS[s].length).toBeGreaterThan(0);
    }
    for (const bad of ["", "nope", null, undefined]) expect(parseChatSort(bad)).toBe(DEFAULT_CHAT_SORT);
  });

  it("parses views and labels every member; unknown → the default", () => {
    for (const v of CHAT_VIEWS) {
      expect(parseChatView(v)).toBe(v);
      expect(CHAT_VIEW_LABELS[v].length).toBeGreaterThan(0);
    }
    for (const bad of ["", "nope", "ARCHIVED", null, undefined]) {
      expect(parseChatView(bad)).toBe(DEFAULT_CHAT_VIEW);
    }
  });

  it("puts every chat in exactly one view, and the counts partition the list", () => {
    expect(chatViewOf(row({ id: "1" }))).toBe("conversations");
    expect(chatViewOf(row({ id: "2", isEmpty: true }))).toBe("drafts");
    expect(chatViewOf(row({ id: "3", archived: true }))).toBe("archived");
    // Archived wins over empty: an archived draft is archived, not a draft.
    expect(chatViewOf(row({ id: "4", archived: true, isEmpty: true }))).toBe("archived");
    const counts = chatViewCounts(rows);
    expect(counts).toEqual({ conversations: 4, drafts: 1, archived: 1 });
    expect(counts.conversations + counts.drafts + counts.archived).toBe(rows.length);
  });

  it("shows only the selected view", () => {
    expect(ids(arrangeChats(rows, view(), NOW))).toEqual(["a", "b", "c", "d"]);
    expect(ids(arrangeChats(rows, view({ view: "drafts" }), NOW))).toEqual(["empty"]);
    expect(ids(arrangeChats(rows, view({ view: "archived" }), NOW))).toEqual(["arch"]);
  });

  it("search and the window narrow WITHIN a view, not across views", () => {
    // "hello there" is in every fixture's preview, including the draft and the
    // archived chat — only the selected view's rows may come back.
    expect(ids(arrangeChats(rows, view({ q: "hello", view: "drafts" }), NOW))).toEqual(["empty"]);
    expect(ids(arrangeChats(rows, view({ q: "hello", view: "archived" }), NOW))).toEqual(["arch"]);
    expect(ids(arrangeChats(rows, view({ view: "drafts", time: "day" }), NOW))).toEqual(["empty"]);
  });

  it("sorts: recent, oldest, most messages (ties by recency), character A–Z (case-insensitive)", () => {
    expect(ids(arrangeChats(rows, view({ sort: "recent" }), NOW))).toEqual(["a", "b", "c", "d"]);
    expect(ids(arrangeChats(rows, view({ sort: "oldest" }), NOW))).toEqual(["d", "c", "b", "a"]);
    expect(ids(arrangeChats(rows, view({ sort: "messages" }), NOW))).toEqual(["b", "c", "d", "a"]);
    expect(ids(arrangeChats(rows, view({ sort: "character" }), NOW))).toEqual(["b", "d", "c", "a"]);
  });

  it("filters by last-activity window", () => {
    expect(ids(arrangeChats(rows, view({ time: "day" }), NOW))).toEqual(["a"]);
    expect(ids(arrangeChats(rows, view({ time: "week" }), NOW))).toEqual(["a"]);
    expect(ids(arrangeChats(rows, view({ time: "month" }), NOW))).toEqual(["a", "b"]);
    expect(ids(arrangeChats(rows, view({ time: "year" }), NOW))).toEqual(["a", "b", "c"]);
  });

  it("searches character, title and preview — every word, any order, any case", () => {
    const list = [
      row({ id: "x", characterName: "Sander", title: "Lighthouse", preview: "The wind at the rail" }),
      row({ id: "y", characterName: "Astrid", title: "Probe", preview: "wind and rain" }),
    ];
    expect(ids(arrangeChats(list, view({ q: "WIND" }), NOW)).sort()).toEqual(["x", "y"]);
    expect(ids(arrangeChats(list, view({ q: "rail sander" }), NOW))).toEqual(["x"]);
    expect(ids(arrangeChats(list, view({ q: "rail astrid" }), NOW))).toEqual([]);
    expect(ids(arrangeChats(list, view({ q: "   " }), NOW)).sort()).toEqual(["x", "y"]);
  });

  it("searches the LATEST message only — an older message's words never match", () => {
    // Rows carry no transcript: `preview` is all the search sees, and the
    // /chats page builds it with `previewFor`, so this goes through that seam.
    const chat = {
      messages: [
        { role: "character" as const, content: "The lighthouse keeper waves.", at: 1 },
        { role: "user" as const, content: "I climb toward the beacon.", at: 2 },
      ],
    };
    const list = [row({ id: "x", preview: previewFor(chat, "Astrid", "you").preview })];
    expect(ids(arrangeChats(list, view({ q: "beacon" }), NOW))).toEqual(["x"]);
    expect(ids(arrangeChats(list, view({ q: "lighthouse" }), NOW))).toEqual([]);
  });

  it("composes window + search + sort, and never mutates its input", () => {
    const before = ids(rows);
    const out = arrangeChats(rows, view({ q: "hello", time: "year", sort: "messages" }), NOW);
    expect(ids(out)).toEqual(["b", "c", "a"]);
    expect(ids(rows)).toEqual(before);
  });
});
