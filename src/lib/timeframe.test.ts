import { describe, expect, it } from "vitest";
import { MS_PER_DAY } from "@/lib/now";
import {
  DEFAULT_TIMEFRAME,
  TIMEFRAMES,
  TIMEFRAME_LABELS,
  parseTimeframe,
  timeframeCutoff,
} from "@/lib/timeframe";

const NOW = 1_800_000_000_000;

describe("timeframe", () => {
  it("parses known values and falls back to the default for anything else", () => {
    for (const t of TIMEFRAMES) expect(parseTimeframe(t)).toBe(t);
    for (const bad of ["", "garbage", "WEEK", null, undefined]) {
      expect(parseTimeframe(bad)).toBe(DEFAULT_TIMEFRAME);
    }
  });

  it("labels every member", () => {
    for (const t of TIMEFRAMES) expect(TIMEFRAME_LABELS[t].length).toBeGreaterThan(0);
  });

  it("'any' has no cutoff; the others reach back the stated number of days", () => {
    expect(timeframeCutoff("any", NOW)).toBeNull();
    expect(NOW - (timeframeCutoff("day", NOW) ?? 0)).toBe(MS_PER_DAY);
    expect(NOW - (timeframeCutoff("week", NOW) ?? 0)).toBe(7 * MS_PER_DAY);
    expect(NOW - (timeframeCutoff("month", NOW) ?? 0)).toBe(30 * MS_PER_DAY);
    expect(NOW - (timeframeCutoff("year", NOW) ?? 0)).toBe(365 * MS_PER_DAY);
  });

  it("windows nest: day ⊂ week ⊂ month ⊂ year", () => {
    const cuts = (["day", "week", "month", "year"] as const).map((t) => timeframeCutoff(t, NOW) ?? 0);
    expect([...cuts].sort((a, b) => b - a)).toEqual(cuts);
  });
});
