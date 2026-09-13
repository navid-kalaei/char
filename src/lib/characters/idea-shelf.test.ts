import { describe, expect, it } from "vitest";
import type { CreatorIdeaWire } from "@/lib/characters/creator-schema";
import { pickShelfIdeas } from "@/lib/characters/idea-shelf";

function idea(ref: string, over: Partial<CreatorIdeaWire> = {}): CreatorIdeaWire {
  return {
    ref,
    text: ref,
    createdAt: 0,
    lastOpenedAt: 0,
    suggestionCounts: {},
    readyCount: 1,
    buildingCount: 0,
    stalledCount: 0,
    castCount: 1,
    castAvatars: [],
    dealing: false,
    ...over,
  };
}

const refs = (xs: CreatorIdeaWire[]) => xs.map((i) => i.ref);

describe("pickShelfIdeas", () => {
  it("drops ideas with no cast from both the slice and the total", () => {
    const out = pickShelfIdeas([idea("a"), idea("empty", { castCount: 0 }), idea("b")]);
    expect(refs(out.shown)).toEqual(["a", "b"]);
    expect(out.total).toBe(2);
  });

  it("puts building and stalled casts first, keeping newest-first within each group", () => {
    const out = pickShelfIdeas(
      [
        idea("new-ready"),
        idea("stalled", { stalledCount: 1 }),
        idea("old-ready"),
        idea("building", { buildingCount: 2 }),
      ],
      10,
    );
    expect(refs(out.shown)).toEqual(["stalled", "building", "new-ready", "old-ready"]);
  });

  it("caps the slice at 3 by default but counts every cast", () => {
    const out = pickShelfIdeas(["a", "b", "c", "d", "e"].map((r) => idea(r)));
    expect(refs(out.shown)).toEqual(["a", "b", "c"]);
    expect(out.total).toBe(5);
  });

  it("does not reorder the caller's array", () => {
    const input = [idea("ready"), idea("building", { buildingCount: 1 })];
    pickShelfIdeas(input);
    expect(refs(input)).toEqual(["ready", "building"]);
  });
});
