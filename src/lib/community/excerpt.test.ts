import { describe, expect, it } from "vitest";
import { EXCERPT_MAX_CHARS, plainExcerpt } from "./excerpt";

describe("plainExcerpt", () => {
  it("strips the SillyTavern markdown conventions and collapses whitespace", () => {
    expect(plainExcerpt('*She looks up.*  "I\'m **sure**," she says.\n\n> really')).toBe(
      'She looks up. "I\'m sure," she says. really',
    );
  });

  it("keeps link text, drops images, code and inline html", () => {
    expect(plainExcerpt("See [the map](http://x) ![alt](http://y) <q>hi</q> `code` ```block```")).toBe(
      "See the map hi code",
    );
  });

  it("removes headings and list markers at line starts only", () => {
    expect(plainExcerpt("## Day one\n- wake\n1. coffee\nrate 5 * 2")).toBe("Day one wake coffee rate 5 2");
  });

  it("cuts on a word boundary with an ellipsis, never mid-word", () => {
    const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
    const out = plainExcerpt(words, 50);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(51);
    expect(out.slice(0, -1).split(" ").every((w) => /^word\d+$/.test(w))).toBe(true);
  });

  it("drops trailing punctuation before the ellipsis", () => {
    expect(plainExcerpt("Hello there, my friend. How are you today", 20)).toBe("Hello there, my…");
  });

  it("still cuts a single unbroken run longer than max", () => {
    expect(plainExcerpt("a".repeat(400), 30)).toBe(`${"a".repeat(30)}…`);
  });

  it("returns short text untouched, and empty for empty", () => {
    expect(plainExcerpt("fine.")).toBe("fine.");
    expect(plainExcerpt("   ")).toBe("");
    expect(EXCERPT_MAX_CHARS).toBe(220);
  });
});
