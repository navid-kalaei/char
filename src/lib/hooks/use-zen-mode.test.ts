// Zen mode's contract with the shell: the flag is mirrored onto <html> as
// `data-zen` (the ONE thing the nav rail reads), cleared on the way out AND on
// unmount — leaving the room must give the next page its rail back — and the
// preference survives a remount (localStorage), so switching chats keeps it.

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useZenMode } from "@/lib/hooks/use-zen-mode";

const hasAttr = () => document.documentElement.hasAttribute("data-zen");

afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-zen");
});

describe("useZenMode", () => {
  it("starts off and mirrors the flag onto <html>", () => {
    const { result } = renderHook(() => useZenMode());
    expect(result.current[0]).toBe(false);
    expect(hasAttr()).toBe(false);
    act(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
    expect(hasAttr()).toBe(true);
    act(() => result.current[1](false));
    expect(hasAttr()).toBe(false);
  });

  it("removes the attribute on unmount even while zen is on", () => {
    const { result, unmount } = renderHook(() => useZenMode());
    act(() => result.current[1](true));
    expect(hasAttr()).toBe(true);
    unmount();
    expect(hasAttr()).toBe(false);
  });

  it("persists across a remount", () => {
    const first = renderHook(() => useZenMode());
    act(() => first.result.current[1](true));
    first.unmount();
    const second = renderHook(() => useZenMode());
    expect(second.result.current[0]).toBe(true);
    expect(hasAttr()).toBe(true);
  });
});
