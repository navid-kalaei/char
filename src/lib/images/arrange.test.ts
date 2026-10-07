// The one runnable check behind My images' sorts + filters (lib/images/arrange.ts).
// Pure functions, no DB, no DOM — `npx vitest run src/lib/images/arrange.test.ts`.

import { describe, it, expect } from "vitest";
import {
  arrangeImages,
  imageSubjects,
  parseImageSort,
  parsePublishedFilter,
  NO_IMAGE_FILTERS,
  type ImageFilters,
} from "@/lib/images/arrange";
import type { GeneratedImageView } from "@/lib/validators";

function img(
  id: string,
  createdAt: number,
  subject: { ref: string; name: string } | null,
  published = false,
): GeneratedImageView {
  return {
    id,
    hash: id.repeat(8),
    url: `/img/${id}`,
    tileUrl: `/img/${id}?tile=1`,
    modelId: "realistic",
    modelName: "Realistic",
    priceMicroPerImage: 20_000,
    prompt: "portrait",
    negative: null,
    explicit: false,
    characterRef: subject?.ref ?? null,
    subjectRef: subject?.ref ?? null,
    subjectName: subject?.name ?? null,
    createdAt,
    published: published
      ? { id: `pub-${id}`, url: `/i/pub-${id}`, reactions: 0, comments: 0 }
      : null,
    anchor: null,
  };
}

const VOSSIN = { ref: "vos1", name: "Vossin" };
// Same NAME, different character — the case that made the filter key a ref.
const VOSSIN_TWIN = { ref: "vos2", name: "Vossin" };
const ZARA = { ref: "zar1", name: "Zara" };
const ARIA = { ref: "ari1", name: "aria" };

// Deliberately NOT in newest-first order: the sorts must not lean on the
// server's ordering, and `oldest` must not be "reverse whatever arrived".
const LIBRARY = [
  img("b", 300, ZARA),
  img("a", 100, VOSSIN, true),
  img("d", 400, null),
  img("c", 200, VOSSIN),
  img("e", 50, ARIA),
  img("f", 250, VOSSIN_TWIN),
];

const ids = (list: GeneratedImageView[]) => list.map((i) => i.id).join("");

describe("arrangeImages", () => {
  it("orders newest and oldest first by createdAt", () => {
    expect(ids(arrangeImages(LIBRARY, "newest", NO_IMAGE_FILTERS))).toBe("dbfcae");
    expect(ids(arrangeImages(LIBRARY, "oldest", NO_IMAGE_FILTERS))).toBe("eacfbd");
  });

  it("sorts A→Z, newest-first within a subject, subject-less last", () => {
    // "aria" leads: localeCompare, not codepoint order, which would file every
    // lowercase name after every capitalised one. Within Vossin, c (200) beats
    // a (100), so a subject's own run stays newest-first. f is the OTHER
    // Vossin — same name, so it sorts alongside them, not by ref.
    const out = ids(arrangeImages(LIBRARY, "az", NO_IMAGE_FILTERS));
    expect(out.startsWith("e")).toBe(true);
    expect(out.endsWith("d")).toBe(true);
    expect(out.slice(1, 4).split("").sort().join("")).toBe("acf");
  });

  it("never mutates the input", () => {
    const before = ids([...LIBRARY]);
    arrangeImages(LIBRARY, "oldest", NO_IMAGE_FILTERS);
    expect(ids([...LIBRARY])).toBe(before);
  });

  it("filters by subject REF, so a same-named twin is a different filter", () => {
    const one: ImageFilters = { subject: VOSSIN.ref, published: "all" };
    expect(ids(arrangeImages(LIBRARY, "newest", one))).toBe("ca");
    expect(
      ids(arrangeImages(LIBRARY, "newest", { subject: VOSSIN_TWIN.ref, published: "all" })),
    ).toBe("f");
  });

  it("filters by publication state, and the two filters compose", () => {
    expect(ids(arrangeImages(LIBRARY, "newest", { subject: null, published: "published" }))).toBe("a");
    expect(ids(arrangeImages(LIBRARY, "newest", { subject: null, published: "unpublished" }))).toBe(
      "dbfce",
    );
    // A live subject with no image matching the other filter is empty, not everything.
    expect(arrangeImages(LIBRARY, "newest", { subject: ZARA.ref, published: "published" })).toEqual(
      [],
    );
  });
});

describe("imageSubjects", () => {
  it("lists each distinct REF once, A→Z by name, dropping the subject-less", () => {
    expect(imageSubjects(LIBRARY)).toEqual([
      { ref: "ari1", name: "aria" },
      { ref: "vos1", name: "Vossin" },
      { ref: "vos2", name: "Vossin" },
      { ref: "zar1", name: "Zara" },
    ]);
    expect(imageSubjects([img("x", 1, VOSSIN), img("y", 2, VOSSIN)])).toEqual([
      { ref: "vos1", name: "Vossin" },
    ]);
  });
});

describe("URL params", () => {
  it("accepts the known values and falls back for everything else", () => {
    expect(parseImageSort("oldest")).toBe("oldest");
    expect(parseImageSort("az")).toBe("az");
    expect(parsePublishedFilter("published")).toBe("published");
    // A hand-typed or stale param must not render an unexplainable empty grid.
    for (const junk of [null, undefined, "", "chatted", "AZ", "__proto__"]) {
      expect(parseImageSort(junk)).toBe("newest");
      expect(parsePublishedFilter(junk)).toBe("all");
    }
  });
});
