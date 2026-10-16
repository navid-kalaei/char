import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MomentsHost } from "./moments-host";
import { ASK_SETTLE_MS, resetMoments, setInputFocused, showMoment } from "./moments-store";

let pathname = "/chats";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

describe("<MomentsHost/>", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMoments();
    pathname = "/chats";
  });
  afterEach(() => {
    resetMoments();
    vi.useRealTimers();
  });

  it("is a live region on the paper's rung (z-consent), above every dialog", () => {
    const { container } = render(<MomentsHost />);
    const region = container.querySelector('[role="status"]');
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(region?.className).toMatch(/\bz-consent\b/);
    expect(region?.className).toMatch(/\bph-no-capture\b/);
  });

  it("shows a toast for its ms, then the next; tap dismisses early", () => {
    render(<MomentsHost />);
    act(() => {
      showMoment({ key: "a", kind: "toast", priority: "achievement", title: "first", ms: 1000 });
      showMoment({ key: "b", kind: "toast", priority: "achievement", title: "second", ms: 2000 });
    });
    expect(screen.getByRole("status").textContent).toContain("first");
    act(() => vi.advanceTimersByTime(1000 + 600));
    expect(screen.getByRole("status").textContent).toContain("second");
    act(() => fireEvent.click(screen.getByRole("button", { name: /second/ })));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  const linked = () =>
    showMoment({
      key: "w",
      kind: "toast",
      priority: "welcome",
      title: "hi",
      ms: 1000,
      links: [{ href: "/", label: "Discover characters" }],
    });

  it("a linked toast is a card with a close button, and a MOVING pointer over it holds it", () => {
    render(<MomentsHost />);
    act(linked);
    const link = screen.getByRole("link", { name: "Discover characters" });
    const card = link.closest("div") as HTMLElement;
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    act(() => fireEvent.mouseMove(card, { movementX: 3, movementY: 0 }));
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("status").textContent).toContain("hi");
    act(() => fireEvent.mouseLeave(card));
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("a parked pointer (the card appears under it: enter + a zero-movement move) never holds the card", () => {
    // Session 5: the welcome showed up under the pointer parked on "Confirm
    // handle" and stayed until the mouse moved; a phone tap fired the same
    // compat mouseenter with no mouseleave and froze it for good.
    render(<MomentsHost />);
    act(linked);
    const card = screen.getByRole("link", { name: "Discover characters" }).closest("div") as HTMLElement;
    act(() => fireEvent.mouseEnter(card));
    act(() => fireEvent.mouseMove(card, { movementX: 0, movementY: 0 }));
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("an ask's timer pauses while the pointer MOVES over it or a control has focus; leaving re-arms it in full", () => {
    render(<MomentsHost />);
    act(() => {
      showMoment({
        key: "ask",
        kind: "ask",
        priority: "ask",
        title: "join?",
        ms: 2000,
        actions: { primary: { label: "Yes" }, secondary: { label: "No" } },
      });
    });
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    const card = screen.getByRole("button", { name: "No" }).closest("div") as HTMLElement;
    act(() => fireEvent.mouseMove(card, { movementX: 2, movementY: 0 }));
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("status").textContent).toContain("join?");
    act(() => fireEvent.mouseLeave(card));
    act(() => vi.advanceTimersByTime(1999));
    expect(screen.getByRole("status").textContent).toContain("join?"); // the FULL ms again
    act(() => fireEvent.focus(screen.getByRole("button", { name: "Yes" })));
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("status").textContent).toContain("join?");
    act(() => fireEvent.blur(screen.getByRole("button", { name: "Yes" })));
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("a tap anywhere on a linked toast dismisses it", () => {
    render(<MomentsHost />);
    act(linked);
    act(() => fireEvent.click(screen.getByText("hi")));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("a tap on an ask's body puts it away with reason 'tap', without selecting an action", () => {
    render(<MomentsHost />);
    const onDismiss = vi.fn();
    const onSecondary = vi.fn();
    act(() =>
      showMoment({
        key: "ask",
        kind: "ask",
        priority: "ask",
        title: "Your story has company",
        onDismiss,
        actions: { primary: { label: "Join Discord", href: "https://discord.gg/x" }, secondary: { label: "No thanks", onSelect: onSecondary } },
      }),
    );
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    act(() => fireEvent.click(screen.getByText("Your story has company")));
    expect(onDismiss).toHaveBeenCalledWith("tap");
    expect(onSecondary).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("an ask renders its two actions as a new-tab anchor and a button, 44px tall, with no ✕ and no timer", () => {
    render(<MomentsHost />);
    const onPrimary = vi.fn();
    const onSecondary = vi.fn();
    act(() => {
      showMoment({
        key: "ask",
        kind: "ask",
        priority: "ask",
        title: "Your story has company",
        actions: {
          primary: { label: "Join Discord", href: "https://discord.gg/x", onSelect: onPrimary },
          secondary: { label: "No thanks", onSelect: onSecondary },
        },
      });
    });
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    const join = screen.getByRole("link", { name: "Join Discord" });
    expect(join.getAttribute("target")).toBe("_blank");
    expect(join.getAttribute("rel")).toBe("noopener noreferrer");
    expect(join.className).toMatch(/\bh-11\b/);
    const no = screen.getByRole("button", { name: "No thanks" });
    expect(no.className).toMatch(/\bh-11\b/);
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByRole("status").textContent).toContain("Your story has company");
    act(() => fireEvent.click(no));
    expect(onSecondary).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("holds an ask while a text field has focus and shows it on blur", () => {
    render(
      <>
        <textarea aria-label="composer" />
        <MomentsHost />
      </>,
    );
    const field = screen.getByRole("textbox", { name: "composer" });
    act(() => field.focus());
    act(() => {
      showMoment({
        key: "ask",
        kind: "ask",
        priority: "ask",
        title: "held",
        actions: { primary: { label: "Yes" }, secondary: { label: "No" } },
      });
    });
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    expect(screen.getByRole("status").textContent).toBe("");
    act(() => field.blur());
    expect(screen.getByRole("status").textContent).toContain("held");
  });

  // Regression (browse pass 2026-10-15): leaving a chat room with the composer
  // focused never released the hold — a removed field fires no focusout in a
  // real browser (jsdom does fire it, so the stale flag is planted directly).
  it("re-reads the live focus on a pathname change, so a stale hold is released", () => {
    const { rerender } = render(<MomentsHost />);
    act(() => setInputFocused(true)); // what the browser left behind
    act(() => {
      showMoment({
        key: "ask",
        kind: "ask",
        priority: "ask",
        title: "held",
        actions: { primary: { label: "Yes" }, secondary: { label: "No" } },
      });
    });
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    expect(screen.getByRole("status").textContent).toBe("");
    pathname = "/";
    rerender(<MomentsHost />);
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    expect(screen.getByRole("status").textContent).toContain("held");
  });
});
