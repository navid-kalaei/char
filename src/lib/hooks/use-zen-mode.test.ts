// Zen mode's contract with the shell: the flag is mirrored onto <html> as
// `data-zen` (the ONE thing the nav rail reads), cleared on the way out AND on
// unmount — leaving the room must give the next page its rail back — and the
// preference survives a remount (localStorage), so switching chats keeps it.
//
// The zen chord (audit H1): Cmd/Ctrl+. toggles zen from anywhere in the room —
// including with the composer focused, because a chord types nothing — and is
// refused while a modal owns the keyboard. The closed character sheet stays
// mounted with aria-hidden, so a hidden modal must NOT block it (the same trap
// the Escape guard documents).

import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isZenShortcut, useZenCinematic, useZenMode, useZenShortcut } from "@/lib/hooks/use-zen-mode";

const hasAttr = () => document.documentElement.hasAttribute("data-zen");

afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-zen");
  document.body.innerHTML = "";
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

const key = (over: Partial<KeyboardEvent> = {}) => ({
  key: ".",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  ...over,
});

function mountModal(hidden: boolean) {
  const el = document.createElement("div");
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  if (hidden) el.setAttribute("aria-hidden", "true");
  document.body.appendChild(el);
}

describe("isZenShortcut", () => {
  it("matches Cmd+. and Ctrl+.", () => {
    expect(isZenShortcut(key({ metaKey: true }), document)).toBe(true);
    expect(isZenShortcut(key({ ctrlKey: true }), document)).toBe(true);
  });

  it("ignores a bare '.', other keys, extra modifiers and auto-repeat", () => {
    expect(isZenShortcut(key(), document)).toBe(false);
    expect(isZenShortcut(key({ metaKey: true, key: "," }), document)).toBe(false);
    expect(isZenShortcut(key({ metaKey: true, altKey: true }), document)).toBe(false);
    expect(isZenShortcut(key({ ctrlKey: true, shiftKey: true }), document)).toBe(false);
    expect(isZenShortcut(key({ metaKey: true, repeat: true }), document)).toBe(false);
  });

  it("is refused while a modal is open", () => {
    mountModal(false);
    expect(isZenShortcut(key({ metaKey: true }), document)).toBe(false);
  });

  it("is NOT blocked by a mounted-but-closed (aria-hidden) modal", () => {
    mountModal(true);
    expect(isZenShortcut(key({ metaKey: true }), document)).toBe(true);
  });

  it("is NOT blocked by a non-modal panel (memory / gallery / context popover)", () => {
    const panel = document.createElement("aside");
    panel.setAttribute("role", "dialog");
    document.body.appendChild(panel);
    expect(isZenShortcut(key({ ctrlKey: true }), document)).toBe(true);
  });
});

describe("useZenShortcut", () => {
  it("toggles with the composer focused, and stops listening on unmount", () => {
    const onToggle = vi.fn();
    const { unmount } = renderHook(() => useZenShortcut(onToggle));
    const composer = document.createElement("textarea");
    document.body.appendChild(composer);
    composer.focus();

    fireEvent.keyDown(composer, { key: ".", metaKey: true });
    expect(onToggle).toHaveBeenCalledTimes(1);

    // A plain '.' typed into the composer is text, not the chord.
    fireEvent.keyDown(composer, { key: "." });
    expect(onToggle).toHaveBeenCalledTimes(1);

    unmount();
    fireEvent.keyDown(composer, { key: ".", metaKey: true });
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("does not fire while a dialog is open", () => {
    const onToggle = vi.fn();
    renderHook(() => useZenShortcut(onToggle));
    mountModal(false);
    fireEvent.keyDown(document.body, { key: ".", ctrlKey: true });
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("prevents the browser default for the chord only", () => {
    renderHook(() => useZenShortcut(vi.fn()));
    const chord = new KeyboardEvent("keydown", { key: ".", metaKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(chord);
    expect(chord.defaultPrevented).toBe(true);
    const plain = new KeyboardEvent("keydown", { key: ".", bubbles: true, cancelable: true });
    document.body.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
  });
});

describe("useZenCinematic", () => {
  it("is off by default, persists across a remount, and is independent of the zen flag", () => {
    const first = renderHook(() => ({ zen: useZenMode(), cinematic: useZenCinematic() }));
    expect(first.result.current.cinematic[0]).toBe(false);
    act(() => first.result.current.cinematic[1](true));
    expect(first.result.current.cinematic[0]).toBe(true);
    // Its own key, beside the zen flag — never folded into it.
    expect(window.localStorage.getItem("char.chat.zen.cinematic")).toBe("true");
    expect(first.result.current.zen[0]).toBe(false);
    first.unmount();

    const second = renderHook(() => useZenCinematic());
    expect(second.result.current[0]).toBe(true);
  });
});
