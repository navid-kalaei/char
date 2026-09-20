import { describe, expect, it } from "vitest";
import { MS_PER_DAY } from "@/lib/now";
import {
  CHAT_SORTS,
  CHAT_SORT_LABELS,
  DEFAULT_CHAT_SORT,
  arrangeChats,
  parseChatSort,
  type ChatListItem,
  type ChatListView,
} from "@/lib/chat/chat-list-arrange";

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
  showEmpty: false,
  showArchived: false,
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

  it("hides empty drafts and archived chats until their toggles are on", () => {
    expect(ids(arrangeChats(rows, view(), NOW))).toEqual(["a", "b", "c", "d"]);
    expect(ids(arrangeChats(rows, view({ showEmpty: true }), NOW))[0]).toBe("empty");
    expect(ids(arrangeChats(rows, view({ showArchived: true }), NOW))).toContain("arch");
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

  it("composes window + search + sort, and never mutates its input", () => {
    const before = ids(rows);
    const out = arrangeChats(rows, view({ q: "hello", time: "year", sort: "messages" }), NOW);
    expect(ids(out)).toEqual(["b", "c", "a"]);
    expect(ids(rows)).toEqual(before);
  });
});
