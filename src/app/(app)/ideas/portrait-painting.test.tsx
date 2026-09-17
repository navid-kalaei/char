import { describe, expect, it, vi, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { PORTRAIT_SLOW_MS, useElapsedPast } from "./portrait-painting";

afterEach(() => vi.useRealTimers());

describe("useElapsedPast", () => {
  it("flips when `since` arrives already past the threshold (late start)", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ since }: { since: number | undefined }) =>
      useElapsedPast(since, PORTRAIT_SLOW_MS), { initialProps: { since: undefined as number | undefined } });
    act(() => vi.advanceTimersByTime(45_000));
    // The portrait started 75 s ago; the hook mounted 45 s ago.
    rerender({ since: Date.now() - 75_000 });
    act(() => vi.advanceTimersByTime(100));
    expect(result.current).toBe(true);
  });

  it("stays false before the threshold", () => {
    vi.useFakeTimers();
    const since = Date.now();
    const { result } = renderHook(() => useElapsedPast(since, PORTRAIT_SLOW_MS));
    act(() => vi.advanceTimersByTime(PORTRAIT_SLOW_MS - 1_000));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(2_000));
    expect(result.current).toBe(true);
  });
});
