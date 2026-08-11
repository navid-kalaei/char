// The pure section builder for the studio character picker: section order,
// the 5-row cap + "view all", last-used sort, and search collapsing to one
// ranked Results section (prefix hits before substring hits).

import { describe, expect, it } from "vitest";
import { buildStudioSections, SECTION_CAP } from "./studio-picker-sections";
import type { StudioPickerCharacter } from "@/lib/studio/studio-schema";

function char(name: string, over: Partial<StudioPickerCharacter> = {}): StudioPickerCharacter {
  return { ref: name.toLowerCase(), name, avatarPath: "/a", favorite: false, lastUsedAt: 0, ...over };
}

describe("buildStudioSections", () => {
  it("orders MY CHARACTERS by last used, newest first", () => {
    const sections = buildStudioSections({
      query: "",
      characters: [char("Old", { lastUsedAt: 1 }), char("New", { lastUsedAt: 9 }), char("Never")],
    });
    expect(sections[0]?.key).toBe("mine");
    expect(sections[0]?.rows.map((r) => r.name)).toEqual(["New", "Old", "Never"]);
  });

  it("caps a long section at SECTION_CAP with a 'more' count, expandable", () => {
    const many = Array.from({ length: 8 }, (_, i) => char(`C${i}`));
    const capped = buildStudioSections({ query: "", characters: many });
    expect(capped[0]?.rows.length).toBe(SECTION_CAP);
    expect(capped[0]?.more).toBe(8 - SECTION_CAP);
    const expanded = buildStudioSections({ query: "", characters: many, expanded: new Set(["mine"]) });
    expect(expanded[0]?.rows.length).toBe(8);
    expect(expanded[0]?.more).toBe(0);
  });

  it("only shows RECENT/FAVORITES when they have members", () => {
    const none = buildStudioSections({ query: "", characters: [char("A")] });
    expect(none.map((s) => s.key)).toEqual(["mine"]);
    const both = buildStudioSections({
      query: "",
      characters: [char("A", { lastUsedAt: 5 }), char("B", { favorite: true })],
    });
    expect(both.map((s) => s.key)).toEqual(["mine", "recent", "favorites"]);
    expect(both[1]?.rows.map((r) => r.name)).toEqual(["A"]);
    expect(both[2]?.rows.map((r) => r.name)).toEqual(["B"]);
  });

  it("a search collapses to ONE ranked Results section (prefix first)", () => {
    const sections = buildStudioSections({
      query: "mi",
      characters: [char("Amira"), char("Mirelle"), char("Bram"), char("Mia", { favorite: true })],
    });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.key).toBe("results");
    expect(sections[0]?.rows.map((r) => r.name)).toEqual(["Mia", "Mirelle", "Amira"]);
  });

  it("an empty result set is an empty Results section, not a crash", () => {
    const sections = buildStudioSections({ query: "zzz", characters: [char("A")] });
    expect(sections[0]?.rows).toEqual([]);
  });
});
