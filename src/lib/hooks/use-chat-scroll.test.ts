import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useChatScroll } from "@/lib/hooks/use-chat-scroll";

// A scroll container whose geometry the test controls. jsdom elements report
// 0 for all scroll metrics, so the distances are defined explicitly.
// scrollHeight 5000, clientHeight 500 → scrollTop at bottom = 4500.
function makeScrollEl(): HTMLDivElement {
  const el = document.createElement("div");
  let scrollTop = 0;
  Object.defineProperty(el, "scrollHeight", { get: () => 5000 });
  Object.defineProperty(el, "clientHeight", { get: () => 500 });
  Object.defineProperty(el, "scrollTop", {
    get: () => scrollTop,
    set: (v: number) => {
      scrollTop = v;
    },
  });
  el.scrollTo = vi.fn();
  return el;
}

// Stable identity — an inline [] would re-run the auto-scroll effect on every
// state-driven rerender and open its programmatic-scroll window, which
// (correctly) suppresses the direction detection these tests exercise.
const MESSAGES: unknown[] = [];

function setup(chatId = "c1") {
  const el = makeScrollEl();
  const render = renderHook(
    ({ id }: { id: string }) => useChatScroll({ messages: MESSAGES, pending: false, chatId: id }),
    { initialProps: { id: chatId } },
  );
  render.result.current.scrollRef.current = el;
  return { ...render, el };
}

// A user scroll: set the position, fire the handler. Direction is derived by
// the hook from consecutive scrollTop values.
function scrollTo(r: ReturnType<typeof setup>, scrollTop: number) {
  act(() => {
    r.el.scrollTop = scrollTop;
    r.result.current.onScroll();
  });
}

describe("useChatScroll headerCollapsed (browser-chrome pattern)", () => {
  it("hides on scroll-down inside history, reveals on any scroll-up", () => {
    const r = setup();
    scrollTo(r, 4500); // land at the bottom
    expect(r.result.current.headerCollapsed).toBe(false);
    scrollTo(r, 2000); // scroll UP into history → stays visible
    expect(r.result.current.headerCollapsed).toBe(false);
    scrollTo(r, 2400); // scroll DOWN, still far from bottom → hides
    expect(r.result.current.headerCollapsed).toBe(true);
    scrollTo(r, 2300); // any scroll UP → reveals again
    expect(r.result.current.headerCollapsed).toBe(false);
  });

  it("always shows at the bottom, and small downward moves near it don't hide", () => {
    const r = setup();
    scrollTo(r, 4500);
    scrollTo(r, 2000);
    scrollTo(r, 2500); // hidden while skimming down
    expect(r.result.current.headerCollapsed).toBe(true);
    scrollTo(r, 4450); // arrive within the at-bottom band → shown
    expect(r.result.current.headerCollapsed).toBe(false);
    expect(r.result.current.atBottom).toBe(true);
    scrollTo(r, 4300); // up a bit, then down again but within COLLAPSE_BEYOND_PX
    scrollTo(r, 4350);
    expect(r.result.current.headerCollapsed).toBe(false);
  });

  it("clears on jumpToLatest and pinToBottom", () => {
    for (const method of ["jumpToLatest", "pinToBottom"] as const) {
      const r = setup();
      scrollTo(r, 4500);
      scrollTo(r, 2000);
      scrollTo(r, 2500);
      expect(r.result.current.headerCollapsed).toBe(true);
      act(() => r.result.current[method]());
      expect(r.result.current.headerCollapsed).toBe(false);
    }
  });

  it("ignores sub-threshold direction jiggles (fling inertia)", () => {
    const r = setup();
    scrollTo(r, 4500);
    scrollTo(r, 2000);
    scrollTo(r, 2500); // hidden while skimming down
    expect(r.result.current.headerCollapsed).toBe(true);
    scrollTo(r, 2490); // 10px up-jiggle at the end of a fling → still hidden
    expect(r.result.current.headerCollapsed).toBe(true);
    scrollTo(r, 2390); // a real 100px pull up → revealed
    expect(r.result.current.headerCollapsed).toBe(false);
    scrollTo(r, 2400); // 10px down-jiggle → still visible
    expect(r.result.current.headerCollapsed).toBe(false);
    // ...but small same-direction steps ACCUMULATE into intent.
    scrollTo(r, 2415);
    scrollTo(r, 2430);
    expect(r.result.current.headerCollapsed).toBe(true);
  });

  it("ignores scroll direction while a programmatic scroll is in flight", () => {
    const r = setup();
    scrollTo(r, 4500);
    scrollTo(r, 2000);
    act(() => r.result.current.jumpToLatest());
    expect(r.result.current.headerCollapsed).toBe(false);
    // The smooth scroll toward the bottom emits downward scroll events —
    // they must not read as "user scrolled down → hide".
    scrollTo(r, 3000);
    expect(r.result.current.headerCollapsed).toBe(false);
  });

  it("pinToBottom scrolls even when messages did not change (an image card landed)", () => {
    const r = setup();
    scrollTo(r, 4500);
    scrollTo(r, 2000); // reading history — the message effect would NOT follow
    const before = vi.mocked(r.el.scrollTo).mock.calls.length;
    act(() => r.result.current.pinToBottom());
    expect(vi.mocked(r.el.scrollTo).mock.calls.length).toBe(before + 1);
    expect(r.result.current.atBottom).toBe(true);
  });

  it("resets on chat switch even when no scroll event fires", () => {
    const r = setup();
    scrollTo(r, 4500);
    scrollTo(r, 2000);
    scrollTo(r, 2500);
    expect(r.result.current.headerCollapsed).toBe(true);
    r.rerender({ id: "c2" });
    expect(r.result.current.headerCollapsed).toBe(false);
  });
});

// VT-031: a notice or late image resized the transcript after the first pin,
// and nothing re-pinned, so the newest reply's action row sat below the fold.
describe("useChatScroll stays pinned through layout changes", () => {
  it("re-pins on a resize while at the bottom, never while reading history", () => {
    const resize: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          resize.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const r = setup();
      r.rerender({ id: "c2" }); // the observer attaches once the ref is set
      const fire = () => act(() => resize.forEach((cb) => cb()));
      expect(resize.length).toBeGreaterThan(0);

      scrollTo(r, 4500); // pinned
      r.el.scrollTop = 4430; // the scroller shrank: no scroll event fires
      fire();
      expect(r.el.scrollTop).toBe(5000);

      scrollTo(r, 2000); // up in history
      fire();
      expect(r.el.scrollTop).toBe(2000);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
