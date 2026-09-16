import { afterEach, describe, expect, it, vi } from "vitest";
import {
  sampleStarterPrompts,
  sampleSuggestionChips,
  STARTER_PROMPT_COUNT,
} from "./suggestion-chips";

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

describe("sampleStarterPrompts", () => {
  it("returns distinct OPENERS only — never a 'same look but…' follow-up", () => {
    for (let i = 0; i < 50; i++) {
      const starters = sampleStarterPrompts();
      expect(starters).toHaveLength(STARTER_PROMPT_COUNT);
      expect(new Set(starters).size).toBe(starters.length);
      for (const s of starters) expect(s).not.toMatch(/^same |^put them somewhere|^make it/);
    }
  });

  it("r=0 lands on the heaviest opener, not the heaviest chip overall", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    expect(sampleStarterPrompts()[0]).toMatch(/close-up portrait/i);
  });
});
