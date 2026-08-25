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

  it("carries the version chip onto catalog, favorite and recent rows alike", () => {
    // Favorites/recents are stored as bare (source, model) refs and rebuild their
    // display fields from the loaded catalog. Resolving only the NAME there — as
    // this did before `version` existed — silently drops the chip on exactly the
    // two sections a returning user looks at first, so both are asserted.
    const withVersion: Record<string, SourceState> = {
      char: {
        models: [
          { id: "char-flash", name: "DeepSeek: DeepSeek V4 Flash", version: "0423" },
          { id: "char-flash-0731", name: "DeepSeek: DeepSeek V4 Flash", version: "0731" },
        ],
        loading: false,
        error: false,
      },
    };
    const sections = buildSections({
      query: "",
      bySource: withVersion,
      favorites: [{ source: "char", model: "char-flash-0731" }],
      recents: [{ source: "char", model: "char-flash" }],
      profiles: [],
    });
    const versionOf = (key: string) =>
      sections
        .find((s) => s.key === key)
        ?.rows.map((r) => (r.kind === "model" ? r.version : undefined));
    expect(versionOf("favorites")).toEqual(["0731"]);
    expect(versionOf("recent")).toEqual(["0423"]);
    expect(versionOf("char")).toEqual(["0423", "0731"]);
  });

  it("matches a query against the version, the only thing telling siblings apart", () => {
    const sections = buildSections({
      query: "0731",
      bySource: {
        char: {
          models: [
            { id: "char-flash", name: "DeepSeek: DeepSeek V4 Flash", version: "0423" },
            { id: "char-flash-0731", name: "DeepSeek: DeepSeek V4 Flash", version: "0731" },
          ],
          loading: false,
          error: false,
        },
      },
      favorites: [],
      recents: [],
      profiles: [],
    });
    expect(sections[0]?.rows.map((r) => r.model)).toEqual(["char-flash-0731"]);
  });

  it("leaves the version undefined for a BYOK model that has none", () => {
    const sections = buildSections({
      query: "",
      bySource,
      favorites: [{ source: "openrouter", model: "or-1" }],
      recents: [],
      profiles: [],
    });
    const row = sections[0]?.rows[0];
    expect(row?.kind === "model" && row.version).toBeUndefined();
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
