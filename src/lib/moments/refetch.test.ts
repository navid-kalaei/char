import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { refetchMoments, useMomentsRefetchTick } from "./refetch";

describe("refetchMoments()", () => {
  it("bumps the tick a subscribed mount reads — one change per call, nothing on a stale mount", () => {
    const { result, unmount } = renderHook(() => useMomentsRefetchTick());
    const start = result.current;
    act(() => refetchMoments());
    expect(result.current).toBe(start + 1);
    act(() => refetchMoments());
    expect(result.current).toBe(start + 2);
    unmount();
    // A tick with no mount is harmless: the next mount's own first GET covers it.
    expect(() => refetchMoments()).not.toThrow();
  });
});
