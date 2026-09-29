import { describe, expect, it, vi } from "vitest";

const reportError = vi.fn();
vi.mock("@/lib/report-error", () => ({ reportError }));

const { shelfFallback } = await import("@/lib/discover/discover-usage");

// drizzle's DrizzleQueryError carries the driver error on `cause`.
const queryError = (code: string) => new Error("Failed query", { cause: { code } });

describe("shelfFallback (VT-119)", () => {
  it("is silent for a missing table (a fresh instance)", () => {
    reportError.mockClear();
    expect(shelfFallback("trending", queryError("42P01"), [])).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a broken query and still returns the empty shelf", () => {
    reportError.mockClear();
    const err = queryError("42725"); // operator is not unique: unknown + unknown
    expect(shelfFallback("trending", err, {})).toEqual({});
    expect(reportError).toHaveBeenCalledWith("discover.trending", err);
  });
});
