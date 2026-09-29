import { describe, expect, it } from "vitest";
import { fillDailySeries } from "@/components/charts/charts";

describe("fillDailySeries (VT-079)", () => {
  it("zero-fills idle days between active ones", () => {
    const out = fillDailySeries([
      { day: "2026-09-13", value: 2 },
      { day: "2026-09-16", value: 5 },
    ]);
    expect(out).toEqual([
      { label: "09-13", value: 2 },
      { label: "09-14", value: 0 },
      { label: "09-15", value: 0 },
      { label: "09-16", value: 5 },
    ]);
  });

  it("spans the range, crossing a month, and never drops an out-of-range day", () => {
    const out = fillDailySeries([{ day: "2026-10-02", value: 1 }], {
      from: "2026-09-29",
      to: "2026-10-01",
    });
    expect(out.map((p) => p.label)).toEqual(["09-29", "09-30", "10-01", "10-02"]);
    expect(out.at(-1)?.value).toBe(1);
  });

  it("keeps an empty series empty, so the chart still says so", () => {
    expect(fillDailySeries([], { from: "2026-09-01", to: "2026-09-30" })).toEqual([]);
  });
});
