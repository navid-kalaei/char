import { describe, expect, it } from "vitest";
import {
  compareRecommended,
  DISCOVER_SORTS,
  DISCOVER_VIEWS,
  sortComparator,
  sortLabel,
  stackFamilies,
  type RankableCard,
} from "./discover-rank";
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

// The sort registry replaced two parallel lists (labels in the toolbar,
// comparators in the browser). These tests are what make that consolidation
// worth anything: every key must produce BOTH, and produce a real ordering.
describe("DISCOVER_SORTS registry", () => {
  const rankable = (over: Partial<RankableCard> & { name: string }): RankableCard => ({
    popularity: 0,
    reactions: 0,
    chatStarted: 0,
    createdAt: 0,
    lastUsedAt: 0,
    ...over,
  });

  it("gives every sort key a distinct, non-empty label", () => {
    const labels = DISCOVER_SORTS.map(sortLabel);
    expect(labels.every((l) => l.length > 0)).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("gives every sort key a comparator that is a total order on ties", () => {
    for (const key of DISCOVER_SORTS) {
      const compare = sortComparator(key);
      // Identical cards must compare equal under EVERY sort, or the grid
      // reshuffles between renders for no reason.
      expect(compare(rankable({ name: "Same" }), rankable({ name: "Same" }))).toBe(0);
    }
  });

  it("sorts by reactions, descending, with an alphabetical tie-break", () => {
    const sorted = [
      rankable({ name: "Zoe", reactions: 2 }),
      rankable({ name: "Ada", reactions: 2 }),
      rankable({ name: "Kim", reactions: 9 }),
    ]
      .sort(sortComparator("loved"))
      .map((c) => c.name);
    expect(sorted).toEqual(["Kim", "Ada", "Zoe"]);
  });

  it("sorts by chats started, descending", () => {
    const sorted = [
      rankable({ name: "Quiet", chatStarted: 1 }),
      rankable({ name: "Busy", chatStarted: 400 }),
    ]
      .sort(sortComparator("chats"))
      .map((c) => c.name);
    expect(sorted).toEqual(["Busy", "Quiet"]);
  });

  it("keeps the pre-existing sorts behaving as they did", () => {
    const cards = [
      rankable({ name: "B", popularity: 1, createdAt: 300, lastUsedAt: 10 }),
      rankable({ name: "A", popularity: 9, createdAt: 100, lastUsedAt: 99 }),
    ];
    expect([...cards].sort(sortComparator("popular")).map((c) => c.name)).toEqual(["A", "B"]);
    expect([...cards].sort(sortComparator("newest")).map((c) => c.name)).toEqual(["B", "A"]);
    expect([...cards].sort(sortComparator("recent")).map((c) => c.name)).toEqual(["A", "B"]);
    expect([...cards].sort(sortComparator("az")).map((c) => c.name)).toEqual(["A", "B"]);
  });

  it("reactions and popularity are INDEPENDENT signals", () => {
    // The whole point of a human signal: a character nobody chats with but
    // everybody loves must be able to top "Most loved" — and vice versa.
    const loved = rankable({ name: "Loved", reactions: 50, popularity: 1 });
    const chatted = rankable({ name: "Chatted", reactions: 0, popularity: 500 });
    expect([chatted, loved].sort(sortComparator("loved"))[0]?.name).toBe("Loved");
    expect([loved, chatted].sort(sortComparator("popular"))[0]?.name).toBe("Chatted");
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

  // VT-097: the derived chat/studio title is this helper at a caller's cap —
  // markers stripped and cut on a word, never "the rain of…".
  it("honours a caller's cap on a word boundary", () => {
    const first =
      "*I push open the heavy archive door and shake the rain off my coat.* Evening.";
    expect(messageSnippet(first, 59)).toBe("I push open the heavy archive door and shake the rain off…");
  });
});

describe("stackFamilies (H3 — co-ranked remix families collapse to one card)", () => {
  const c = (id: string, remixOfId?: string) => ({ id, ...(remixOfId ? { remixOfId } : {}) });

  it("collapses an original and its remixes into one stack, best-ranked first", () => {
    // Ranked order: the original leads, two of its remixes follow.
    const stacks = stackFamilies([c("orig"), c("a", "orig"), c("b", "orig")]);
    expect(stacks).toHaveLength(1);
    expect(stacks[0]?.face.id).toBe("orig");
    expect(stacks[0]?.variants.map((v) => v.id)).toEqual(["a", "b"]);
  });

  it("gives the stack the position of its BEST-ranked member, whoever that is", () => {
    // The remix outranks its original (H5: rank on merit) — so the remix holds
    // the slot, at the position it earned, and the original becomes a variant.
    const stacks = stackFamilies([c("x"), c("remix", "orig"), c("orig"), c("y")]);
    expect(stacks.map((s) => s.face.id)).toEqual(["x", "remix", "y"]);
    expect(stacks[1]?.variants.map((v) => v.id)).toEqual(["orig"]);
  });

  it("stacks a whole chain (a remix of a remix) under one root", () => {
    const stacks = stackFamilies([c("orig"), c("kid", "orig"), c("grandkid", "kid")]);
    expect(stacks).toHaveLength(1);
    expect(stacks[0]?.variants.map((v) => v.id)).toEqual(["kid", "grandkid"]);
  });

  it("still groups siblings whose original is NOT in this grid", () => {
    // The original may be filtered out, tombstoned or simply not loaded — its
    // remixes are still the near-identical pair the affordance exists for.
    const stacks = stackFamilies([c("a", "missing"), c("b", "missing")]);
    expect(stacks.map((s) => s.face.id)).toEqual(["a"]);
    expect(stacks[0]?.variants.map((v) => v.id)).toEqual(["b"]);
  });

  it("leaves a lone remix as an ordinary card (no phantom '+0 variants')", () => {
    const stacks = stackFamilies([c("solo", "missing"), c("other")]);
    expect(stacks.map((s) => s.face.id)).toEqual(["solo", "other"]);
    expect(stacks.every((s) => s.variants.length === 0)).toBe(true);
  });

  it("never stacks unrelated cards, and leaves an all-originals grid untouched", () => {
    const stacks = stackFamilies([c("a"), c("b"), c("c")]);
    expect(stacks.map((s) => s.face.id)).toEqual(["a", "b", "c"]);
    expect(stacks.every((s) => s.variants.length === 0)).toBe(true);
  });

  it("terminates on a self-referencing or cyclic payload", () => {
    // Can't happen (the graph is acyclic by construction) — but an unbounded
    // walk over an untrusted payload would be a hung render, not a wrong count.
    const stacks = stackFamilies([c("self", "self"), c("p", "q"), c("q", "p")]);
    expect(stacks.length).toBeGreaterThan(0);
  });
});
