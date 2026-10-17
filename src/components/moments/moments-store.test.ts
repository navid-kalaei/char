import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASK_SETTLE_MS,
  ASK_TOAST_MS,
  dismissMoment,
  holdForConsent,
  MOMENT_GAP_MS,
  resetMoments,
  setInputFocused,
  setModalOpen,
  setPathname,
  showMoment,
  useCurrentMoment,
  type DismissReason,
  type Moment,
} from "./moments-store";
import { renderHook } from "@testing-library/react";

// ── Drift guard: the slot's timings are product decisions (fragility rule 3) ──
describe("attention slot constants", () => {
  it("keeps the approved gap and settle time", () => {
    expect(MOMENT_GAP_MS).toBe(600);
    expect(ASK_SETTLE_MS).toBe(1500);
    expect(ASK_TOAST_MS).toBe(20_000);
  });
});

const toast = (key: string, priority: Moment["priority"] = "achievement", ms = 1000): Moment => ({
  key,
  kind: "toast",
  priority,
  title: key,
  ms,
});
const ask = (key = "ask"): Moment => ({
  key,
  kind: "ask",
  priority: "ask",
  title: key,
  actions: { primary: { label: "Yes" }, secondary: { label: "No" } },
});

/** The current moment's key as the host would read it. */
function current(): string | null {
  const { result } = renderHook(() => useCurrentMoment());
  return result.current?.key ?? null;
}

/** Arrive on a calm page and let the ask settle time pass. */
function calmAndSettled(pathname = "/chats") {
  setPathname(pathname);
  vi.advanceTimersByTime(ASK_SETTLE_MS);
}

describe("the attention slot", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMoments();
  });
  afterEach(() => {
    resetMoments();
    vi.useRealTimers();
  });

  it("orders by priority (welcome > achievement > ask), then FIFO", () => {
    setPathname("/chats/abc123"); // held, so the order is decided by the queue
    showMoment(ask());
    showMoment(toast("a1"));
    showMoment(toast("a2"));
    showMoment(toast("welcome", "welcome"));
    setPathname("/chats");
    expect(current()).toBe("welcome");
    vi.advanceTimersByTime(1000 + MOMENT_GAP_MS);
    expect(current()).toBe("a1");
    vi.advanceTimersByTime(1000 + MOMENT_GAP_MS);
    expect(current()).toBe("a2");
    vi.advanceTimersByTime(1000 + MOMENT_GAP_MS);
    expect(current()).toBeNull(); // toasts showed here: the ask waits for the next pathname (decision 3)
    calmAndSettled("/");
    expect(current()).toBe("ask");
  });

  it("shows one at a time with the gap between them", () => {
    calmAndSettled();
    showMoment(toast("first"));
    showMoment(toast("second"));
    expect(current()).toBe("first");
    vi.advanceTimersByTime(1000);
    expect(current()).toBeNull(); // the gap
    vi.advanceTimersByTime(MOMENT_GAP_MS - 1);
    expect(current()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(current()).toBe("second");
  });

  it("ignores a second moment with the same key while the first is queued or showing", () => {
    calmAndSettled();
    showMoment(toast("w", "welcome", 1000));
    showMoment(toast("dup"));
    showMoment(toast("dup"));
    showMoment(toast("w", "welcome", 1000));
    vi.advanceTimersByTime(1000 + MOMENT_GAP_MS);
    expect(current()).toBe("dup");
    vi.advanceTimersByTime(1000 + MOMENT_GAP_MS);
    expect(current()).toBeNull();
  });

  it("holds everything on a focused route and shows on the next calm pathname", () => {
    setPathname("/chats/abc123");
    showMoment(toast("t"));
    showMoment(ask());
    vi.advanceTimersByTime(ASK_SETTLE_MS * 2);
    expect(current()).toBeNull();
    setPathname("/chats");
    expect(current()).toBe("t");
  });

  it("holds everything under the consent gate until it is released", () => {
    calmAndSettled();
    const release = holdForConsent();
    expect(document.documentElement.hasAttribute("data-consent-open")).toBe(true);
    showMoment(toast("t"));
    expect(current()).toBeNull();
    release();
    expect(document.documentElement.hasAttribute("data-consent-open")).toBe(false);
    expect(current()).toBe("t");
  });

  it("an ask waits for the settle time on a calm pathname; a toast does not", () => {
    setPathname("/chats");
    showMoment(ask());
    vi.advanceTimersByTime(ASK_SETTLE_MS - 1);
    expect(current()).toBeNull(); // still settling
    vi.advanceTimersByTime(1);
    expect(current()).toBe("ask");
    resetMoments();
    setPathname("/chats");
    showMoment(toast("t"));
    expect(current()).toBe("t"); // immediately
  });

  it("an ask holds while a text field has focus; a toast does not", () => {
    calmAndSettled();
    setInputFocused(true);
    showMoment(ask());
    expect(current()).toBeNull();
    showMoment(toast("t"));
    expect(current()).toBe("t");
    vi.advanceTimersByTime(1000 + MOMENT_GAP_MS);
    expect(current()).toBeNull();
    calmAndSettled("/"); // past the toast's pathname (decision 3)…
    expect(current()).toBeNull(); // …the field still holds it
    setInputFocused(false);
    expect(current()).toBe("ask");
  });

  it("an ask holds until the NEXT pathname once a toast showed on this one (decision 3)", () => {
    calmAndSettled("/");
    showMoment(toast("achievement:first_message"));
    showMoment(ask());
    expect(current()).toBe("achievement:first_message");
    vi.advanceTimersByTime(1000 + MOMENT_GAP_MS);
    expect(current()).toBeNull(); // not the ask: a toast showed here
    vi.advanceTimersByTime(ASK_SETTLE_MS * 10);
    expect(current()).toBeNull();
    setPathname("/chats");
    expect(current()).toBeNull(); // the settle time still applies
    vi.advanceTimersByTime(ASK_SETTLE_MS);
    expect(current()).toBe("ask");
  });

  it("a toast shelved by a modal and returning does not extend the hold past the next pathname", () => {
    calmAndSettled("/");
    showMoment(toast("t", "achievement", 5000));
    setModalOpen(true);
    setModalOpen(false);
    expect(current()).toBe("t");
    vi.advanceTimersByTime(5000 + MOMENT_GAP_MS);
    setPathname("/chats");
    showMoment(ask());
    vi.advanceTimersByTime(ASK_SETTLE_MS);
    expect(current()).toBe("ask"); // the toast's second take was on "/", not here
  });

  // Regression: ISSUE-002 — a toast carried onto the next page left the ask free to follow it there
  // Found by /qa on 2026-10-16 (Session 8): "It begins" → tap Chats → the ask 0.6 s after it left
  it("a toast still showing when the pathname changes holds the ask on the NEW pathname too (decision 3)", () => {
    calmAndSettled("/");
    showMoment(toast("achievement:first_message", "achievement", 3200));
    vi.advanceTimersByTime(800);
    setPathname("/chats"); // a calm page: the toast keeps running here
    showMoment(ask());
    expect(current()).toBe("achievement:first_message");
    vi.advanceTimersByTime(2400 + MOMENT_GAP_MS + ASK_SETTLE_MS * 10);
    expect(current()).toBeNull(); // the toast showed on /chats as well
    setPathname("/characters");
    vi.advanceTimersByTime(ASK_SETTLE_MS);
    expect(current()).toBe("ask");
  });

  it("an ask on a toast-free pathname still shows after the settle (the hold is not a never)", () => {
    setPathname("/chats");
    showMoment(ask());
    vi.advanceTimersByTime(ASK_SETTLE_MS);
    expect(current()).toBe("ask");
  });

  it("an ask with `ms` leaves by itself with reason 'timer' and is not re-queued (decision 4)", () => {
    calmAndSettled();
    const reasons: DismissReason[] = [];
    const onShow = vi.fn();
    showMoment({ ...ask(), ms: ASK_TOAST_MS, onShow, onDismiss: (r) => reasons.push(r) });
    expect(current()).toBe("ask");
    vi.advanceTimersByTime(ASK_TOAST_MS - 1);
    expect(current()).toBe("ask");
    vi.advanceTimersByTime(1);
    expect(current()).toBeNull();
    expect(reasons).toEqual(["timer"]);
    expect(onShow).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MOMENT_GAP_MS + ASK_SETTLE_MS);
    expect(current()).toBeNull();
  });

  it("navigation dismisses a current ask and records 'navigation'", () => {
    calmAndSettled();
    const reasons: DismissReason[] = [];
    showMoment({ ...ask(), onDismiss: (r) => reasons.push(r) });
    expect(current()).toBe("ask");
    setPathname("/");
    expect(current()).toBeNull();
    expect(reasons).toEqual(["navigation"]);
    vi.advanceTimersByTime(MOMENT_GAP_MS + ASK_SETTLE_MS);
    expect(current()).toBeNull(); // gone, not re-queued
  });

  it("a queued item survives a pathname change", () => {
    setPathname("/chats/abc123");
    showMoment(ask());
    setPathname("/studio/xyz");
    setPathname("/images/abc");
    expect(current()).toBeNull();
    calmAndSettled("/images");
    expect(current()).toBe("ask");
  });

  it("a current toast keeps running across calm pages and is dismissed by a focused route (seen is seen)", () => {
    calmAndSettled();
    const reasons: DismissReason[] = [];
    showMoment({ ...toast("welcome", "welcome", 9_000), onDismiss: (r) => reasons.push(r) });
    vi.advanceTimersByTime(5000);
    setPathname("/ideas/new");
    expect(current()).toBe("welcome");
    // Session 4: tapping a character within the welcome's 9 s used to bring the
    // welcome back, in full, on the first calm page after the first chat.
    setPathname("/c/abc123");
    expect(current()).toBeNull();
    expect(reasons).toEqual(["navigation"]);
    setPathname("/");
    vi.advanceTimersByTime(MOMENT_GAP_MS + ASK_SETTLE_MS);
    expect(current()).toBeNull();
  });

  it("a modal layer holds everything; a showing moment is shelved and returns in full, stamped once", () => {
    calmAndSettled();
    const onShow = vi.fn();
    showMoment({ ...ask(), onShow });
    expect(current()).toBe("ask");
    expect(onShow).toHaveBeenCalledTimes(1);
    setModalOpen(true);
    expect(current()).toBeNull();
    showMoment(toast("t"));
    expect(current()).toBeNull();
    setModalOpen(false);
    // Priority still applies to the re-queued ask: the toast goes first…
    expect(current()).toBe("t");
    vi.advanceTimersByTime(1000 + MOMENT_GAP_MS);
    // …and the ask, held by that toast until the next pathname (decision 3),
    // returns there with no second "shown" stamp.
    expect(current()).toBeNull();
    calmAndSettled("/");
    expect(current()).toBe("ask");
    expect(onShow).toHaveBeenCalledTimes(1);
    setModalOpen(true);
    setModalOpen(false);
    expect(current()).toBe("ask");
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("onShow fires when the moment shows, not when it is queued", () => {
    setPathname("/chats/abc123");
    const onShow = vi.fn();
    showMoment({ ...ask(), onShow });
    expect(onShow).not.toHaveBeenCalled();
    calmAndSettled();
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("the dismiss reasons reach onDismiss and the timer reason is 'timer'", () => {
    calmAndSettled();
    const reasons: DismissReason[] = [];
    showMoment({ ...toast("t"), onDismiss: (r) => reasons.push(r) });
    vi.advanceTimersByTime(1000);
    showMoment({ ...toast("u"), onDismiss: (r) => reasons.push(r) });
    vi.advanceTimersByTime(MOMENT_GAP_MS);
    dismissMoment("close");
    expect(reasons).toEqual(["timer", "close"]);
  });
});
