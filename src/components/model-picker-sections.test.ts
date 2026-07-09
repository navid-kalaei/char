import { describe, it, expect } from "vitest";
import { buildSections, type SourceState } from "./model-picker-sections";

const bySource: Record<string, SourceState> = {
  char: { models: [{ id: "char-a", name: "Char A" }], loading: false, error: false },
  openrouter: {
    models: [
      { id: "or-1", name: "OR One" },
      { id: "or-2", name: "OR Two" },
    ],
    loading: false,
    error: false,
  },
};

describe("buildSections", () => {
  it("returns curated groups in order when there is no query", () => {
    const sections = buildSections({
      query: "",
      bySource,
      favorites: [{ source: "openrouter", model: "or-1" }],
      recents: [{ source: "char", model: "char-a" }],
      profiles: [{ id: "p1", name: "My Profile", source: "openrouter", model: "or-1" }],
    });
    expect(sections.map((s) => s.key)).toEqual([
      "favorites",
      "recent",
      "char",
      "profiles",
      "src:openrouter",
    ]);
    // The favorite row resolves its display name from the loaded catalog.
    expect(sections[0]?.rows).toHaveLength(1);
    expect(sections[0]?.rows[0]?.name).toBe("OR One");
  });

  it("drops a recent that is also a favorite", () => {
    const sections = buildSections({
      query: "",
      bySource,
      favorites: [{ source: "char", model: "char-a" }],
      recents: [{ source: "char", model: "char-a" }],
      profiles: [],
    });
    expect(sections.map((s) => s.key)).not.toContain("recent");
  });

  it("collapses to a single ranked Results group when querying", () => {
    const sections = buildSections({
      query: "one",
      bySource,
      favorites: [],
      recents: [],
      profiles: [],
    });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.key).toBe("results");
    // Only "OR One" matches "one".
    expect(sections[0]?.rows.map((r) => r.model)).toEqual(["or-1"]);
  });

  it("ranks a matching profile, then favorite, then char, then plain BYOK", () => {
    const sections = buildSections({
      query: "model",
      bySource: {
        char: { models: [{ id: "char-model", name: "Char Model" }], loading: false, error: false },
        openrouter: {
          models: [
            { id: "or-fav", name: "OR Model Fav" },
            { id: "or-plain", name: "OR Model Plain" },
          ],
          loading: false,
          error: false,
        },
      },
      favorites: [{ source: "openrouter", model: "or-fav" }],
      recents: [],
      profiles: [{ id: "p1", name: "Model Profile", source: "openrouter", model: "or-fav" }],
    });
    expect(sections[0]?.rows.map((r) => r.key)).toEqual([
      "p:p1", // profile (rank -1)
      "m:openrouter:or-fav", // favorite BYOK (rank 1)
      "m:char:char-model", // non-fav char (rank 2)
      "m:openrouter:or-plain", // non-fav BYOK (rank 3)
    ]);
  });

  it("caps the results list and reports the overflow", () => {
    const models = Array.from({ length: 70 }, (_, i) => ({ id: `m${i}`, name: `match ${i}` }));
    const sections = buildSections({
      query: "match",
      bySource: { openrouter: { models, loading: false, error: false } },
      favorites: [],
      recents: [],
      profiles: [],
    });
    expect(sections[0]?.rows).toHaveLength(60);
    expect(sections[0]?.hint).toContain("showing 60 of 70");
  });
});
