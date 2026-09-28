import { afterEach, describe, expect, it, vi } from "vitest";
import {
  sampleStarterPrompts,
  sampleSuggestionChips,
  seededRandom,
  STARTER_PROMPT_COUNT,
  SUGGESTION_CHIP_COUNT,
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

// The pages seed the sampler (a stable key + the display-clock day), so a
// reload renders the same chips — a per-request Math.random made the studio
// unscreenshottable (visual-regression.md §5).
describe("seeded sampling", () => {
  it("the same key picks the same chips", () => {
    expect(sampleStarterPrompts(STARTER_PROMPT_COUNT, seededRandom("studio-home:20346"))).toEqual(
      sampleStarterPrompts(STARTER_PROMPT_COUNT, seededRandom("studio-home:20346")),
    );
    expect(sampleSuggestionChips(SUGGESTION_CHIP_COUNT, seededRandom("visstudaazzz:20346"))).toEqual(
      sampleSuggestionChips(SUGGESTION_CHIP_COUNT, seededRandom("visstudaazzz:20346")),
    );
  });

  it("different days reach different picks", () => {
    const seen = new Set<string>();
    for (let day = 0; day < 30; day++) {
      seen.add(sampleSuggestionChips(SUGGESTION_CHIP_COUNT, seededRandom(`k:${day}`)).join("|"));
    }
    expect(seen.size).toBeGreaterThan(3);
  });

  it("keeps the contract: distinct, counted, openers only", () => {
    for (let day = 0; day < 50; day++) {
      const chips = sampleSuggestionChips(3, seededRandom(`k:${day}`));
      expect(chips).toHaveLength(3);
      expect(new Set(chips).size).toBe(3);
      for (const s of sampleStarterPrompts(STARTER_PROMPT_COUNT, seededRandom(`s:${day}`))) {
        expect(s).not.toMatch(/^same |^put them somewhere|^make it/);
      }
    }
  });

  it("the stream stays in [0, 1)", () => {
    const r = seededRandom("x");
    for (let i = 0; i < 1000; i++) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});
