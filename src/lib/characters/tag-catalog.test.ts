import { describe, expect, it } from "vitest";
import {
  ALL_CATALOG_TAGS,
  POPULAR_TAGS,
  TAG_CATALOG,
  addTag,
  catalogTagFor,
} from "./tag-catalog";

describe("tag catalog", () => {
  // Drift guard (fragility rule 3). The UI advertises "Browse all N tags in M
  // categories" from these derived values — if someone edits a category and the
  // count is ever re-typed as a literal, this is what fails.
  it("derives its advertised totals from the one list", () => {
    expect(ALL_CATALOG_TAGS).toHaveLength(
      TAG_CATALOG.reduce((n, g) => n + g.tags.length, 0),
    );
    expect(ALL_CATALOG_TAGS.length).toBeGreaterThan(0);
    expect(TAG_CATALOG.length).toBeGreaterThan(0);
  });

  it("has no duplicate tag across categories", () => {
    const seen = new Set(ALL_CATALOG_TAGS.map((t) => t.toLowerCase()));
    expect(seen.size).toBe(ALL_CATALOG_TAGS.length);
  });

  // The real bug this catches: a "Popular" chip that no category contains can be
  // added from the inline row but never un-picked in the browser overlay. The
  // source design shipped exactly this ("Romance" popular, "Romantic" in catalog).
  it("keeps every popular tag inside the catalog", () => {
    for (const tag of POPULAR_TAGS) {
      expect(ALL_CATALOG_TAGS, `popular tag ${tag} is not in any category`).toContain(tag);
    }
  });
});

describe("addTag", () => {
  it("normalises a typed tag to the catalog's casing", () => {
    expect(addTag([], "fantasy")).toEqual(["Fantasy"]);
    expect(catalogTagFor("  DARK & GRITTY ")).toBe("Dark & gritty");
  });

  it("keeps free-text tags that aren't in the catalog", () => {
    expect(addTag([], "my own tag")).toEqual(["my own tag"]);
    expect(catalogTagFor("my own tag")).toBeUndefined();
  });

  it("rejects blanks and case-insensitive duplicates by identity", () => {
    const tags = ["Fantasy"];
    expect(addTag(tags, "   ")).toBe(tags); // same reference ⇒ caller skips the write
    expect(addTag(tags, "fantasy")).toBe(tags);
    expect(addTag(tags, "Noir")).toEqual(["Fantasy", "Noir"]);
  });
});
