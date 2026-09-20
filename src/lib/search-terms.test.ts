import { describe, expect, it } from "vitest";
import {
  SEARCH_MAX_QUERY_LEN,
  SEARCH_MAX_TERMS,
  escapeLike,
  matchesAllTerms,
  normalizeQuery,
  searchTerms,
} from "@/lib/search-terms";

describe("search terms", () => {
  it("normalizes whitespace and clips the query", () => {
    expect(normalizeQuery("  dragon \n  tavern ")).toBe("dragon tavern");
    expect(normalizeQuery(undefined)).toBe("");
    expect(normalizeQuery("x".repeat(500)).length).toBe(SEARCH_MAX_QUERY_LEN);
  });

  it("splits into lower-cased, unique, capped words", () => {
    expect(searchTerms("Dragon dragon TAVERN")).toEqual(["dragon", "tavern"]);
    expect(searchTerms("a b c d e f g h")).toHaveLength(SEARCH_MAX_TERMS);
    expect(searchTerms("   ")).toEqual([]);
  });

  it("matches only when EVERY term is present, in any order", () => {
    const hay = "the tavern's dragon".toLowerCase();
    expect(matchesAllTerms(hay, ["dragon", "tavern"])).toBe(true);
    expect(matchesAllTerms(hay, ["dragon", "castle"])).toBe(false);
    expect(matchesAllTerms(hay, [])).toBe(true);
  });

  it("escapes LIKE metacharacters so they match literally", () => {
    expect(escapeLike("100%")).toBe("100\\%");
    expect(escapeLike("snake_case")).toBe("snake\\_case");
    expect(escapeLike("a\\b")).toBe("a\\\\b");
    expect(escapeLike("plain")).toBe("plain");
  });
});
