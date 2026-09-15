import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRereadOnSettle } from "./use-reread-on-settle";

describe("useRereadOnSettle (audit L4)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reads on mount, again when a turn settles, and once more after the delay", () => {
    const reread = vi.fn();
    const { rerender } = renderHook(({ pending }) => useRereadOnSettle(pending, reread, 1000), {
      initialProps: { pending: false },
    });
    expect(reread).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(reread).toHaveBeenCalledTimes(1); // mount is not a settle: no delayed read

    rerender({ pending: true });
    expect(reread).toHaveBeenCalledTimes(1);
    rerender({ pending: false });
    expect(reread).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(999);
    expect(reread).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(reread).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(10_000);
    expect(reread).toHaveBeenCalledTimes(3); // ONE delayed read, not a poll
  });

  it("the delayed read dies with the next turn and with the component", () => {
    const reread = vi.fn();
    const { rerender, unmount } = renderHook(({ pending }) => useRereadOnSettle(pending, reread, 1000), {
      initialProps: { pending: true },
    });
    rerender({ pending: false });
    rerender({ pending: true }); // next send before the timer fired
    vi.advanceTimersByTime(1000);
    expect(reread).toHaveBeenCalledTimes(1);

    rerender({ pending: false });
    unmount();
    vi.advanceTimersByTime(1000);
    expect(reread).toHaveBeenCalledTimes(2);
  });
});
