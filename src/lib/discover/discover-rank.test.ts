import { describe, expect, it } from "vitest";
import { compareRecommended, DISCOVER_VIEWS } from "./discover-rank";
import { messageSnippet, SNIPPET_MAX_CHARS } from "@/lib/chat/chat-snippet";

const card = (name: string, popularity: number, trendingRank?: number) => ({
  name,
  popularity,
  ...(trendingRank === undefined ? {} : { trendingRank }),
});

describe("compareRecommended", () => {
  it("puts the trending ranking first, in its own order", () => {
    const sorted = [card("C", 900), card("B", 0, 1), card("A", 0, 0)]
      .sort(compareRecommended)
      .map((c) => c.name);
    // A hugely popular non-trending card still yields to what's moving now.
    expect(sorted).toEqual(["A", "B", "C"]);
  });

  it("falls back to popularity, then to name", () => {
    const sorted = [card("Zoe", 5), card("Ada", 5), card("Kim", 7)]
      .sort(compareRecommended)
      .map((c) => c.name);
    expect(sorted).toEqual(["Kim", "Ada", "Zoe"]);
  });

  it("is a total order — equal cards never reshuffle between renders", () => {
    const a = card("Same", 3);
    const b = card("Same", 3);
    expect(compareRecommended(a, b)).toBe(0);
  });
});

describe("DISCOVER_VIEWS", () => {
  it("has no duplicate chip labels (a dupe would render two identical chips)", () => {
    const keys = DISCOVER_VIEWS.map((v) => v.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("messageSnippet", () => {
  it("strips markdown markers and collapses whitespace", () => {
    expect(messageSnippet("*she turns*\n\n  So… **you came back**")).toBe(
      "she turns So… you came back"
    );
  });

  it("returns '' for empty / whitespace-only content", () => {
    expect(messageSnippet(undefined)).toBe("");
    expect(messageSnippet("   \n ")).toBe("");
  });

  it("truncates long text on a word boundary with an ellipsis", () => {
    const out = messageSnippet("word ".repeat(80));
    expect(out.length).toBeLessThanOrEqual(SNIPPET_MAX_CHARS + 1);
    expect(out.endsWith("…")).toBe(true);
    expect(out.endsWith(" …")).toBe(false);
  });

  it("truncates mid-token when there is no usable word boundary", () => {
    const out = messageSnippet("x".repeat(400));
    expect(out).toBe(`${"x".repeat(SNIPPET_MAX_CHARS)}…`);
  });
});
