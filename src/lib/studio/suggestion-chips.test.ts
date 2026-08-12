import { afterEach, describe, expect, it, vi } from "vitest";
import { sampleSuggestionChips } from "./suggestion-chips";

afterEach(() => vi.restoreAllMocks());

describe("sampleSuggestionChips", () => {
  it("returns exactly 2 distinct chips", () => {
    const chips = sampleSuggestionChips();
    expect(chips).toHaveLength(2);
    expect(new Set(chips).size).toBe(2);
  });

  it("samples by weight — r=0 lands on the first (heaviest-listed) entry", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const [first, second] = sampleSuggestionChips();
    expect(first).toMatch(/change the outfit/i);
    // without replacement: the second draw can't repeat the first
    expect(second).not.toBe(first);
  });

  it("r→1 never overflows the pool (float-edge fallback)", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.999999999);
    expect(sampleSuggestionChips()).toHaveLength(2);
  });
});
