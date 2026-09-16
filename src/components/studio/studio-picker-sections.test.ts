// The pure section builder for the studio character picker: section order,
// the 5-row cap + "view all", last-used sort, and search collapsing to one
// ranked Results section (prefix hits before substring hits).

import { describe, expect, it } from "vitest";
import {
  buildCommunitySection,
  buildStudioSections,
  SECTION_CAP,
} from "./studio-picker-sections";
import type {
  StudioCommunityCharacter,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";

function char(name: string, over: Partial<StudioPickerCharacter> = {}): StudioPickerCharacter {
  return {
    ref: name.toLowerCase(),
    name,
    avatarPath: "/a",
    favorite: false,
    lastUsedAt: 0,
    studioUsedAt: 0,
    imageCount: 0,
    ...over,
  };
}

function communityChar(name: string): StudioCommunityCharacter {
  return {
    publicId: name.toLowerCase(),
    name,
    avatarPath: "/a",
    tags: [],
    popularity: 0,
    chatStarted: 0,
    isMine: false,
    creatorHandle: null,
  };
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

describe("buildCommunitySection", () => {
  it("hides for both a failed load (null) and launch-empty ([])", () => {
    // Rule 13: the inline section can't explain itself either way — the
    // browse modal is where empty-vs-failed differ.
    expect(buildCommunitySection(null)).toBeNull();
    expect(buildCommunitySection([])).toBeNull();
  });

  it("caps at SECTION_CAP with the remainder in `more`", () => {
    const many = Array.from({ length: 8 }, (_, i) => communityChar(`C${i}`));
    const section = buildCommunitySection(many);
    expect(section?.rows.length).toBe(SECTION_CAP);
    expect(section?.more).toBe(8 - SECTION_CAP);
    expect(section?.label).toBe("From the community");
  });

  it("preserves the server's pre-ranked order — no client re-sort", () => {
    const section = buildCommunitySection([
      communityChar("Zed"),
      communityChar("Ada"),
      communityChar("Mid"),
    ]);
    expect(section?.rows.map((r) => r.name)).toEqual(["Zed", "Ada", "Mid"]);
    expect(section?.more).toBe(0);
  });
});
