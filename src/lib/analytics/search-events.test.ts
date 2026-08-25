import { describe, expect, it } from "vitest";
import {
  DISCOVER_SEARCH_EVENT,
  SEARCH_TERM_MAX_CHARS,
  normalizeSearchTerm,
} from "@/lib/analytics/search-events";
import { CLIENT_EVENTS, EVENT_PROPS } from "@/lib/analytics/analytics-events";

describe("normalizeSearchTerm", () => {
  it("lowercases, trims, and collapses whitespace", () => {
    expect(normalizeSearchTerm("  Detective   NOIR ")).toBe("detective noir");
  });

  it("caps at SEARCH_TERM_MAX_CHARS instead of dropping", () => {
    const long = "a".repeat(500);
    expect(normalizeSearchTerm(long)).toHaveLength(SEARCH_TERM_MAX_CHARS);
  });

  it("rejects noise: empty, single char, non-strings", () => {
    expect(normalizeSearchTerm("")).toBeNull();
    expect(normalizeSearchTerm("   ")).toBeNull();
    expect(normalizeSearchTerm("d")).toBeNull();
    expect(normalizeSearchTerm(42)).toBeNull();
    expect(normalizeSearchTerm(undefined)).toBeNull();
  });

  it("is idempotent (normalizing a normalized term is a no-op)", () => {
    const once = normalizeSearchTerm("  Cozy  Vampire ");
    expect(normalizeSearchTerm(once)).toBe(once);
  });
});

describe("discover_searched wiring", () => {
  it("is client-allowlisted with a term schema", () => {
    expect(CLIENT_EVENTS.has(DISCOVER_SEARCH_EVENT)).toBe(true);
    const schema = EVENT_PROPS[DISCOVER_SEARCH_EVENT];
    expect(schema).toBeDefined();
    expect(schema?.safeParse({ term: "detective" }).success).toBe(true);
  });
});
