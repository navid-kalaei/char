import { describe, expect, it } from "vitest";
import {
  IDEA_FILTERS,
  IDEA_FILTER_LABELS,
  IDEA_SORTS,
  IDEA_SORT_LABELS,
  arrangeIdeas,
  parseIdeaFilter,
  parseIdeaSort,
  type IdeaListItem,
  type IdeaListView,
} from "@/lib/characters/idea-list-arrange";

const row = (over: Partial<IdeaListItem> & { id: string }): IdeaListItem & { id: string } => ({
  text: "a quiet ranger",
  createdAt: 100,
  lastOpenedAt: 100,
  castCount: 0,
  ...over,
});
const view = (over: Partial<IdeaListView> = {}): IdeaListView => ({
  q: "",
  sort: "newest",
  filter: "all",
  ...over,
});
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

const rows = [
  row({ id: "a", text: "a wry canal-boat mechanic", createdAt: 3, lastOpenedAt: 1, castCount: 0 }),
  row({ id: "b", text: "a lighthouse keeper who writes to {{user}}", createdAt: 2, lastOpenedAt: 3, castCount: 5 }),
  row({ id: "c", text: "a tidal-marsh ranger", createdAt: 1, lastOpenedAt: 2, castCount: 2 }),
];

describe("arrangeIdeas", () => {
  it("defaults to newest first and keeps every row", () => {
    expect(ids(arrangeIdeas(rows, view(), "Nav"))).toEqual(["a", "b", "c"]);
  });

  it("sorts by last opened and by cast size, newest as the tie-break", () => {
    expect(ids(arrangeIdeas(rows, view({ sort: "opened" }), "Nav"))).toEqual(["b", "c", "a"]);
    expect(ids(arrangeIdeas(rows, view({ sort: "cast" }), "Nav"))).toEqual(["b", "c", "a"]);
    const tied = [row({ id: "x", createdAt: 1 }), row({ id: "y", createdAt: 2 })];
    expect(ids(arrangeIdeas(tied, view({ sort: "cast" }), "Nav"))).toEqual(["y", "x"]);
  });

  it("filters on whether the idea has a cast", () => {
    expect(ids(arrangeIdeas(rows, view({ filter: "cast" }), "Nav"))).toEqual(["b", "c"]);
    expect(ids(arrangeIdeas(rows, view({ filter: "none" }), "Nav"))).toEqual(["a"]);
  });

  it("searches the sentence as displayed — words ANDed, {{user}} resolved", () => {
    expect(ids(arrangeIdeas(rows, view({ q: "RANGER" }), "Nav"))).toEqual(["c"]);
    expect(ids(arrangeIdeas(rows, view({ q: "canal ranger" }), "Nav"))).toEqual([]);
    expect(ids(arrangeIdeas(rows, view({ q: "nav" }), "Nav"))).toEqual(["b"]);
    expect(ids(arrangeIdeas(rows, view({ q: "{{user}}" }), "Nav"))).toEqual([]);
  });

  it("parses a URL param to a member of the union, unknown → default", () => {
    expect(parseIdeaSort("cast")).toBe("cast");
    expect(parseIdeaSort("bogus")).toBe("newest");
    expect(parseIdeaFilter("none")).toBe("none");
    expect(parseIdeaFilter(null)).toBe("all");
  });

  it("labels every member of both unions", () => {
    for (const s of IDEA_SORTS) expect(IDEA_SORT_LABELS[s]).toBeTruthy();
    for (const f of IDEA_FILTERS) expect(IDEA_FILTER_LABELS[f]).toBeTruthy();
  });
});
