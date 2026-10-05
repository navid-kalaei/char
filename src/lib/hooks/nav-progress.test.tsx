// The one "a navigation is in flight" signal (M-6): the shell lights the
// destination tab from it and NavProgress draws the bar from it.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigationSettled, navigationStarted, usePendingPath } from "./nav-progress";

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/chats?view=drafts");
});
afterEach(() => {
  act(() => navigationSettled());
  vi.useRealTimers();
});

describe("nav-progress", () => {
  it("reports the destination path until the navigation settles", () => {
    const { result } = renderHook(() => usePendingPath());
    expect(result.current).toBeNull();
    act(() => navigationStarted("/studio?prompt=x"));
    expect(result.current).toBe("/studio");
    act(() => navigationSettled());
    expect(result.current).toBeNull();
  });

  it("ignores a navigation to the URL we are already on", () => {
    const { result } = renderHook(() => usePendingPath());
    act(() => navigationStarted("/chats?view=drafts"));
    expect(result.current).toBeNull();
  });

  it("a later navigation replaces an earlier one", () => {
    const { result } = renderHook(() => usePendingPath());
    act(() => navigationStarted("/studio"));
    act(() => navigationStarted("/inbox"));
    expect(result.current).toBe("/inbox");
  });

  it("gives up on a navigation that never lands", () => {
    const { result } = renderHook(() => usePendingPath());
    act(() => navigationStarted("/studio"));
    act(() => vi.advanceTimersByTime(10_000));
    expect(result.current).toBeNull();
  });
});
