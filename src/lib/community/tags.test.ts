import { describe, it, expect } from "vitest";
import { tagKey } from "@/lib/community/types";
import { tagUrl } from "@/lib/community/urls";
import {
  displayTags,
  hasTagKey,
  isBrowsableTag,
  popularTags,
  relatedTags,
  tagLabel,
} from "@/lib/community/tags";

// The tag layer is pure by design (a tag has no table), so all of it is
// testable without a database. What the booted-server suite can't cheaply
// cover — the spelling equivalences and the tie-breaks — lives here.

describe("tagKey", () => {
  it("collapses every spelling of one tag to one key", () => {
    const keys = new Set(["Sci-Fi", "sci fi", "SciFi", "  SCI_FI  ", "sci.fi"].map(tagKey));
    expect([...keys]).toEqual(["scifi"]);
  });

  it("is empty for a tag made only of punctuation — nothing to browse", () => {
    expect(tagKey("---")).toBe("");
    expect(tagKey("  ")).toBe("");
  });

  it("keeps digits, which real tags use", () => {
    expect(tagKey("Sci-Fi 2049")).toBe("scifi2049");
  });
});

describe("tagUrl", () => {
  it("normalizes so every doorway to a tag lands on the same page", () => {
    expect(tagUrl("Sci-Fi")).toBe("/t/scifi");
    expect(tagUrl("sci fi")).toBe(tagUrl("SCIFI"));
  });
});

describe("isBrowsableTag / displayTags", () => {
  it("drops the platform stoplist — those are not doorways", () => {
    expect(isBrowsableTag("ROOT")).toBe(false);
    expect(isBrowsableTag("gpt4")).toBe(false);
    expect(isBrowsableTag("Tsundere")).toBe(true);
  });

  it("drops the reserved nsfw marker (it is a rating, not a theme)", () => {
    expect(isBrowsableTag("NSFW")).toBe(false);
  });

  it("preserves the creator's spelling of what it keeps", () => {
    expect(displayTags(["Sci-Fi", "ROOT", "Tsundere"])).toEqual(["Sci-Fi", "Tsundere"]);
  });
});

describe("hasTagKey", () => {
  it("matches across spellings", () => {
    expect(hasTagKey({ tags: ["Sci-Fi"] }, "scifi")).toBe(true);
    expect(hasTagKey({ tags: ["science fiction"] }, "scifi")).toBe(false);
  });
});

describe("tagLabel", () => {
  it("shows the most common spelling", () => {
    const items = [{ tags: ["Sci-Fi"] }, { tags: ["Sci-Fi"] }, { tags: ["scifi"] }];
    expect(tagLabel("scifi", items)).toBe("Sci-Fi");
  });

  it("breaks ties alphabetically so the header is stable between renders", () => {
    const items = [{ tags: ["Sci-Fi"] }, { tags: ["scifi"] }];
    expect(tagLabel("scifi", items)).toBe("Sci-Fi");
    expect(tagLabel("scifi", [...items].reverse())).toBe("Sci-Fi");
  });

  it("falls back to the key when nothing carries the tag (an empty tag page)", () => {
    expect(tagLabel("chronomancer", [])).toBe("chronomancer");
  });
});

describe("popularTags", () => {
  it("counts once per ITEM, so a sloppily-tagged card can't outvote a theme", () => {
    const items = [
      { tags: ["Sci-Fi", "sci fi", "SCIFI"] }, // one card, three spellings
      { tags: ["Fantasy"] },
      { tags: ["Fantasy"] },
    ];
    expect(popularTags(items, 2)).toEqual(["Fantasy", "Sci-Fi"]);
  });

  it("excludes the stoplist and the requested tag", () => {
    const items = [{ tags: ["Tsundere", "ROOT", "Fantasy"] }];
    expect(popularTags(items, 5, "tsundere")).toEqual(["Fantasy"]);
  });

  it("honours the limit", () => {
    const items = [{ tags: ["a1", "b2", "c3", "d4"] }];
    expect(popularTags(items, 2)).toHaveLength(2);
  });
});

describe("relatedTags", () => {
  const all = [
    { tags: ["Fantasy", "Mage"] },
    { tags: ["Fantasy"] },
    { tags: ["Chronomancer", "Timetravel"] },
  ];

  it("offers what CO-OCCURS with the tag when it has content", () => {
    const matched = [{ tags: ["Chronomancer", "Timetravel"] }];
    expect(relatedTags("chronomancer", matched, all)).toEqual(["Timetravel"]);
  });

  it("falls back to the platform's popular tags for a fully-empty tag", () => {
    expect(relatedTags("nothinghere", [], all)[0]).toBe("Fantasy");
  });

  it("never offers the tag you are already on", () => {
    expect(relatedTags("fantasy", all, all)).not.toContain("Fantasy");
  });
});
