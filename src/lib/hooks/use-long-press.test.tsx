// The long-press timer arms only for a touch that starts in the pressable's
// OWN DOM. A portaled sheet rendered inside the pressable bubbles its touches
// through the React tree; without the guard a swipe on the sheet re-opened it.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLongPress } from "./use-long-press";

function Pressable({ onLongPress }: { onLongPress: () => void }) {
  const press = useLongPress(onLongPress, true);
  return (
    <div data-testid="row" {...press}>
      bubble
      {createPortal(<div data-testid="sheet">sheet</div>, document.body)}
    </div>
  );
}

const touch = (x = 0, y = 0) => ({ touches: [{ clientX: x, clientY: y }] });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useLongPress", () => {
  it("fires after a still hold on the element itself", () => {
    const fn = vi.fn();
    render(<Pressable onLongPress={fn} />);
    fireEvent.touchStart(screen.getByTestId("row"), touch());
    act(() => vi.advanceTimersByTime(500));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("ignores a touch that starts in a portaled child (the sheet it opened)", () => {
    const fn = vi.fn();
    render(<Pressable onLongPress={fn} />);
    fireEvent.touchStart(screen.getByTestId("sheet"), touch());
    act(() => vi.advanceTimersByTime(500));
    expect(fn).not.toHaveBeenCalled();
  });

  it("movement cancels", () => {
    const fn = vi.fn();
    render(<Pressable onLongPress={fn} />);
    const row = screen.getByTestId("row");
    fireEvent.touchStart(row, touch(0, 0));
    fireEvent.touchMove(row, touch(0, 30));
    act(() => vi.advanceTimersByTime(500));
    expect(fn).not.toHaveBeenCalled();
  });
});
