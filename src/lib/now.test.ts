import { afterEach, describe, expect, it, vi } from "vitest";
import { MS_PER_DAY, displayNowMs } from "./now";
import { formatRelativeTime } from "./relative-time";

// The display clock (docs/testing/visual-regression.md §4.4): CHAR_FAKE_NOW pins
// DISPLAY reads to one instant; blank means unset; garbage throws; production
// ignores it.
const PIN = "2026-09-15T12:00:00Z";
const PIN_MS = Date.parse(PIN);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("displayNowMs", () => {
  it("returns the pinned instant", () => {
    vi.stubEnv("CHAR_FAKE_NOW", PIN);
    expect(displayNowMs()).toBe(PIN_MS);
    vi.stubEnv("CHAR_FAKE_NOW", "2026-09-15T14:00:00.500+02:00");
    expect(displayNowMs()).toBe(PIN_MS + 500);
  });

  it("treats unset, empty and whitespace as the real clock", () => {
    for (const v of [undefined, "", "   "]) {
      vi.stubEnv("CHAR_FAKE_NOW", v);
      const before = Date.now();
      const got = displayNowMs();
      expect(got).toBeGreaterThanOrEqual(before);
      expect(got).toBeLessThanOrEqual(Date.now());
    }
  });

  it("throws on a non-blank value that is not a full ISO instant", () => {
    for (const v of ["2026-09-15", "2026-09-15T12:00:00", "yesterday", "1757937600000", "2026-13-45T99:00:00Z"]) {
      vi.stubEnv("CHAR_FAKE_NOW", v);
      expect(() => displayNowMs(), v).toThrow(/CHAR_FAKE_NOW must be a full ISO instant/);
    }
  });

  it("ignores the pin — even a garbage one — under NODE_ENV=production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CHAR_FAKE_NOW", PIN);
    expect(Math.abs(displayNowMs() - Date.now())).toBeLessThan(1000);
    vi.stubEnv("CHAR_FAKE_NOW", "garbage");
    expect(() => displayNowMs()).not.toThrow();
  });
});

describe("formatRelativeTime under a pinned display clock", () => {
  it("renders relative labels against the instant, not the real clock", () => {
    vi.stubEnv("CHAR_FAKE_NOW", PIN);
    expect(formatRelativeTime(PIN_MS - 3 * MS_PER_DAY)).toBe("3d ago");
    expect(formatRelativeTime(PIN_MS - 5 * 60_000, { suffix: false })).toBe("5m");
  });

  it("falls through to an absolute date past 7 days", () => {
    vi.stubEnv("CHAR_FAKE_NOW", PIN);
    const ts = PIN_MS - 10 * MS_PER_DAY;
    expect(formatRelativeTime(ts)).toBe(new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  });

  it("renders a row written AFTER the instant (the real clock) as just now", () => {
    vi.stubEnv("CHAR_FAKE_NOW", PIN);
    expect(formatRelativeTime(PIN_MS + 12 * MS_PER_DAY)).toBe("just now");
    expect(formatRelativeTime(PIN_MS + 12 * MS_PER_DAY, { suffix: false })).toBe("now");
  });
});
