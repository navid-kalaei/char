import { describe, expect, it } from "vitest";
import {
  BIO_MAX,
  BioLinkSchema,
  BioSchema,
  DisplayNameSchema,
  HANDLE_CHARS_ERROR,
  HANDLE_LENGTH_ERROR,
  HANDLE_MAX,
  HANDLE_RESERVED_ERROR,
  HandleSchema,
  RESERVED_HANDLES,
  checkHandle,
  handleSuggestions,
  normalizeHandle,
  parseGallerySort,
} from "@/lib/community/validators";
import { GALLERY_SORTS } from "@/lib/community/types";

describe("HandleSchema", () => {
  it("accepts lowercase letters, digits and underscore in 3–20 chars", () => {
    for (const ok of ["yuki", "yukidraws", "a_b", "user_123", "000", "a".repeat(HANDLE_MAX)]) {
      expect(HandleSchema.safeParse(ok).success, ok).toBe(true);
    }
  });

  it("normalizes case and surrounding whitespace", () => {
    expect(HandleSchema.parse("  YukiDraws  ")).toBe("yukidraws");
    expect(normalizeHandle(" YUKI ")).toBe("yuki");
  });

  it("rejects too-short and too-long handles with the length message", () => {
    for (const bad of ["", "a", "ab", "a".repeat(HANDLE_MAX + 1)]) {
      const res = checkHandle(bad);
      expect(res.ok, bad).toBe(false);
      if (!res.ok) expect(res.error).toBe(HANDLE_LENGTH_ERROR);
    }
  });

  it("rejects spaces, symbols, hyphens and unicode with the charset message", () => {
    // All long enough to clear the length check first — order matters (a 2-char
    // handle reads as too-short, not as a charset complaint).
    for (const bad of ["yuki draws", "Yuki Draws!", "yuki-draws", "yuki.draws", "yuki@x", "ゆきちゃん"]) {
      const res = checkHandle(bad);
      expect(res.ok, bad).toBe(false);
      if (!res.ok) expect(res.error).toBe(HANDLE_CHARS_ERROR);
    }
  });

  it("rejects every reserved word, case-insensitively", () => {
    for (const word of RESERVED_HANDLES) {
      const res = checkHandle(word);
      expect(res.ok, word).toBe(false);
      if (!res.ok) expect(res.error).toBe(HANDLE_RESERVED_ERROR);
    }
    const upper = checkHandle("ADMIN");
    expect(upper.ok).toBe(false);
    if (!upper.ok) expect(upper.error).toBe(HANDLE_RESERVED_ERROR);
  });

  it("reserves the community route names and the rendered identities", () => {
    // Regression guard: architecture §7's route names + the attribution strings.
    for (const word of ["admin", "gallery", "img", "favorites", "inbox", "anonymous", "deleted"]) {
      expect(RESERVED_HANDLES).toContain(word);
    }
  });

  it("rejects non-string input", () => {
    expect(checkHandle(undefined).ok).toBe(false);
    expect(checkHandle(42).ok).toBe(false);
    expect(checkHandle({ handle: "yuki" }).ok).toBe(false);
  });
});

describe("handleSuggestions", () => {
  it("offers claimable alternatives that differ from the input", () => {
    const suggestions = handleSuggestions("yuki");
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions).not.toContain("yuki");
    for (const s of suggestions) {
      expect(HandleSchema.safeParse(s).success, s).toBe(true);
    }
  });

  it("never emits a suggestion over the length cap", () => {
    for (const s of handleSuggestions("a".repeat(HANDLE_MAX))) {
      expect(s.length).toBeLessThanOrEqual(HANDLE_MAX);
    }
  });

  it("strips invalid characters from the seed before suffixing", () => {
    for (const s of handleSuggestions("Yuki Draws!")) {
      expect(HandleSchema.safeParse(s).success, s).toBe(true);
    }
    expect(handleSuggestions("!!!")).toEqual([]);
  });

  it("is deterministic (so the route's response is testable)", () => {
    expect(handleSuggestions("yuki")).toEqual(handleSuggestions("yuki"));
  });
});

describe("bio + display name caps", () => {
  it("caps the bio at BIO_MAX characters", () => {
    expect(BioSchema.safeParse("a".repeat(BIO_MAX)).success).toBe(true);
    expect(BioSchema.safeParse("a".repeat(BIO_MAX + 1)).success).toBe(false);
  });

  it("accepts only http(s) bio links (no javascript:/data: smuggling)", () => {
    expect(BioLinkSchema.safeParse("https://pixiv.net/yuki").success).toBe(true);
    expect(BioLinkSchema.safeParse("").success).toBe(true);
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "pixiv.net/yuki", "ftp://x/y"]) {
      expect(BioLinkSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("allows spaces and emoji in a display name but not emptiness", () => {
    expect(DisplayNameSchema.safeParse("Yuki Nakamura 🌙").success).toBe(true);
    expect(DisplayNameSchema.safeParse("   ").success).toBe(false);
    expect(DisplayNameSchema.safeParse("a".repeat(200)).success).toBe(false);
  });
});

describe("parseGallerySort", () => {
  it("round-trips every member of the closed set", () => {
    for (const sort of GALLERY_SORTS) {
      expect(parseGallerySort(sort)).toBe(sort);
    }
  });

  it("falls back to Trending (the landing sort) on junk, empty, and absent", () => {
    for (const raw of [undefined, "", "sideways", "TOP", "most-loved"]) {
      expect(parseGallerySort(raw), String(raw)).toBe("trending");
    }
  });

  // Wire-compat pin: "top" is Most loved's WIRE VALUE. Shared ?sort=top URLs
  // and three hardcoded callers (/t/[tag], Discover, the OG card) depend on it
  // staying in the union — renaming it is a link-breaking change.
  it('keeps "top" parsing as itself', () => {
    expect(parseGallerySort("top")).toBe("top");
  });
});
