// The pure section builder for the studio character picker: the bounded
// server rows → MY CHARACTERS · n (server count, "view all" count), RECENT as
// their used prefix, FAVORITES. The search is a server request now (ranked in
// SQL — test:list-paging), so there is no search branch to test here.

import { describe, expect, it } from "vitest";
import {
  buildCommunitySection,
  buildStudioSections,
  SECTION_CAP,
} from "./studio-picker-sections";
import type {
  StudioCommunityCharacter,
  StudioPickerCharacter,
  StudioPickerPage,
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

const page = (items: StudioPickerCharacter[], total = items.length): StudioPickerPage => ({ items, total });
const NONE = page([]);

function communityChar(name: string): StudioCommunityCharacter {
  return {
    publicId: name.toLowerCase(),
    name,
    avatarPath: "/a",
    tags: [],
    popularity: 0,
    chatStarted: 0,
    price: null,
    isMine: false,
    creatorHandle: null,
  };
}

describe("buildStudioSections", () => {
  it("MY CHARACTERS keeps the server's order and labels the SERVER count", () => {
    const sections = buildStudioSections({
      mine: page([char("New", { lastUsedAt: 9 }), char("Old", { lastUsedAt: 1 }), char("Never")]),
      favorites: NONE,
    });
    expect(sections[0]?.key).toBe("mine");
    expect(sections[0]?.label).toBe("My characters · 3");
    expect(sections[0]?.rows.map((r) => r.name)).toEqual(["New", "Old", "Never"]);
  });

  it("'more' counts the whole library past the capped rows, not the rows held", () => {
    const held = Array.from({ length: SECTION_CAP }, (_, i) => char(`C${i}`));
    const [mine] = buildStudioSections({ mine: page(held, 57), favorites: NONE });
    expect(mine?.label).toBe("My characters · 57");
    expect(mine?.rows).toHaveLength(SECTION_CAP);
    expect(mine?.more).toBe(57 - SECTION_CAP);
  });

  it("RECENT is the used prefix; only MINE has a 'view all'", () => {
    const sections = buildStudioSections({
      mine: page([char("A", { lastUsedAt: 5 }), char("B", { studioUsedAt: 2, lastUsedAt: 2 }), char("C")], 40),
      favorites: page([char("F", { favorite: true })], 12),
    });
    expect(sections.map((s) => s.key)).toEqual(["mine", "recent", "favorites"]);
    expect(sections[1]?.rows.map((r) => r.name)).toEqual(["A", "B"]);
    expect(sections[1]?.more).toBe(0);
    expect(sections[2]?.rows.map((r) => r.name)).toEqual(["F"]);
    expect(sections[2]?.more).toBe(0);
  });

  it("only shows RECENT/FAVORITES when they have members", () => {
    expect(buildStudioSections({ mine: page([char("A")]), favorites: NONE }).map((s) => s.key)).toEqual(["mine"]);
    expect(buildStudioSections({ mine: NONE, favorites: NONE }).map((s) => s.label)).toEqual(["My characters · 0"]);
  });
});

describe("buildCommunitySection", () => {
  it("hides for both a failed load (null) and launch-empty ([])", () => {
    // Rule 13: the inline section can't explain itself either way — the
    // browse modal is where empty-vs-failed differ.
    expect(buildCommunitySection(null)).toBeNull();
    expect(buildCommunitySection({ items: [], total: 0 })).toBeNull();
  });

  it("caps at SECTION_CAP; `more` counts the whole opted-in set, not the rows held", () => {
    const held = Array.from({ length: 8 }, (_, i) => communityChar(`C${i}`));
    const section = buildCommunitySection({ items: held, total: 130 });
    expect(section?.rows.length).toBe(SECTION_CAP);
    expect(section?.more).toBe(130 - SECTION_CAP);
    expect(section?.label).toBe("From the community");
  });

  it("preserves the server's ranked order — no client re-sort", () => {
    const section = buildCommunitySection({
      items: [communityChar("Zed"), communityChar("Ada"), communityChar("Mid")],
      total: 3,
    });
    expect(section?.rows.map((r) => r.name)).toEqual(["Zed", "Ada", "Mid"]);
    expect(section?.more).toBe(0);
  });
});
