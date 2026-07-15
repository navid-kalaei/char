import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDiscoverFilters } from "@/lib/hooks/use-discover-filters";

afterEach(() => {
  vi.restoreAllMocks();
  // reset URL so tests don't leak history state into each other
  window.history.replaceState(null, "", "/");
});

function setup(initialTag: string | null = null, initialQuery = "") {
  return renderHook(() => useDiscoverFilters({ initialTag, initialQuery }));
}

describe("useDiscoverFilters", () => {
  it("PUSHES one history entry on the first browse → filter step", () => {
    const push = vi.spyOn(window.history, "pushState").mockImplementation(() => {});
    const replace = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
    const { result } = setup();

    act(() => result.current.commit("anime", ""));

    expect(push).toHaveBeenCalledOnce();
    expect(push.mock.calls[0]?.[2]).toBe("/?tag=anime");
    expect(replace).not.toHaveBeenCalled();
    expect(result.current.activeTag).toBe("anime");
    expect(result.current.filtering).toBe(true);
  });

  it("REPLACES (never pushes) when refining an already-active filter", () => {
    const { result } = setup();
    act(() => result.current.commit("anime", "")); // first: push

    const push = vi.spyOn(window.history, "pushState").mockImplementation(() => {});
    const replace = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
    act(() => result.current.commit("anime", "cute")); // refine

    expect(replace).toHaveBeenCalledOnce();
    expect(replace.mock.calls[0]?.[2]).toBe("/?tag=anime&q=cute");
    expect(push).not.toHaveBeenCalled();
  });

  it("pops the entry we pushed when cleared (Back and Clear agree)", () => {
    const { result } = setup();
    act(() => result.current.commit("anime", "")); // we own a pushed entry

    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    act(() => result.current.clear());

    expect(back).toHaveBeenCalledOnce();
  });

  it("re-derives filter state from the URL on popstate (without writing history)", () => {
    const { result } = setup();
    // Put a filtered URL in place FIRST (real replaceState), then spy — the
    // popstate handler reads window.location and must not itself write history.
    window.history.replaceState(null, "", "/?tag=fantasy&q=dragon");
    const push = vi.spyOn(window.history, "pushState").mockImplementation(() => {});
    const replace = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(result.current.activeTag).toBe("fantasy");
    expect(result.current.query).toBe("dragon");
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});
