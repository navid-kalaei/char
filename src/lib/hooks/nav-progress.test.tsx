// The one "a navigation is in flight" signal (M-6): the shell lights the
// destination tab from it and NavProgress draws the bar from it. It also says
// whether that navigation is a PAGE change, for the body's view transition
// (mobile session 6).

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPageChange,
  navigationSettled,
  navigationStarted,
  usePageChangePending,
  usePendingPath,
} from "./nav-progress";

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
    act(() => navigationStarted("/studio?prompt=x", "push"));
    expect(result.current).toBe("/studio");
    act(() => navigationSettled());
    expect(result.current).toBeNull();
  });

  it("ignores a navigation to the URL we are already on", () => {
    const { result } = renderHook(() => usePendingPath());
    act(() => navigationStarted("/chats?view=drafts", "push"));
    expect(result.current).toBeNull();
  });

  it("a later navigation replaces an earlier one", () => {
    const { result } = renderHook(() => usePendingPath());
    act(() => navigationStarted("/studio", "push"));
    act(() => navigationStarted("/inbox", "push"));
    expect(result.current).toBe("/inbox");
  });

  it("gives up on a navigation that never lands", () => {
    const { result } = renderHook(() => usePendingPath());
    act(() => navigationStarted("/studio", "push"));
    act(() => vi.advanceTimersByTime(10_000));
    expect(result.current).toBeNull();
  });

  describe("page change (the body's view transition)", () => {
    function setHidden(hidden: boolean) {
      Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }
    afterEach(() => setHidden(false));

    it("is dropped when the tab hides mid-navigation (Chrome rejects a hidden transition)", () => {
      const path = renderHook(() => usePendingPath());
      const change = renderHook(() => usePageChangePending());
      act(() => navigationStarted("/studio", "push"));
      expect(change.result.current).toBe(true);
      act(() => setHidden(true));
      expect(change.result.current).toBe(false);
      expect(path.result.current).toBe("/studio");
    });

    it("never starts as a page change on a hidden tab", () => {
      const { result } = renderHook(() => usePageChangePending());
      act(() => setHidden(true));
      act(() => navigationStarted("/studio", "push"));
      expect(result.current).toBe(false);
    });

    it("is pending for a push or replace to another path, until it settles", () => {
      const { result } = renderHook(() => usePageChangePending());
      expect(result.current).toBe(false);
      act(() => navigationStarted("/studio", "push"));
      expect(result.current).toBe(true);
      act(() => navigationSettled());
      expect(result.current).toBe(false);
      act(() => navigationStarted("/inbox", "replace"));
      expect(result.current).toBe(true);
    });

    it("a query-only change (a sort, a tab, a filter) is still a navigation but not a page change", () => {
      const { result } = renderHook(() => ({ path: usePendingPath(), page: usePageChangePending() }));
      act(() => navigationStarted("/chats?sort=oldest", "replace"));
      expect(result.current).toEqual({ path: "/chats", page: false });
    });

    it("a traverse (back/forward, router.back()) is not one", () => {
      expect(isPageChange("/chats/abc/def", "/chats", "traverse")).toBe(false);
      expect(isPageChange("/inbox", "/", "traverse")).toBe(false);
    });

    it("the character sheet over a browse grid is not one, the real page elsewhere is", () => {
      // Intercepted into the (public) layout's modal slot: Discover, a tag, a
      // profile, and sheet-to-sheet from a hard-loaded character page.
      expect(isPageChange("/", "/c/abc/vera", "push")).toBe(false);
      expect(isPageChange("/t/noir", "/c/abc", "push")).toBe(false);
      expect(isPageChange("/u/navid", "/c/abc", "push")).toBe(false);
      expect(isPageChange("/c/abc", "/c/def", "push")).toBe(false);
      // From an app page the same link lands on the full character page.
      expect(isPageChange("/chats", "/c/abc/vera", "push")).toBe(true);
      expect(isPageChange("/settings", "/c/abc", "push")).toBe(true);
      // The bare /c index is a page, not a sheet.
      expect(isPageChange("/", "/c", "push")).toBe(true);
    });

    it("paging inside an image viewer is not one; opening or closing it is", () => {
      expect(isPageChange("/i/abc", "/i/def", "replace")).toBe(false);
      expect(isPageChange("/images/abc", "/images/def", "replace")).toBe(false);
      expect(isPageChange("/i", "/i/abc", "push")).toBe(true);
      expect(isPageChange("/images/abc", "/images", "push")).toBe(true);
      expect(isPageChange("/i/abc", "/images/abc", "push")).toBe(true);
    });
  });
});
