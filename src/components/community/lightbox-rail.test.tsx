// The phone rail's drag zones react only to a touch that starts in their own
// DOM: the reaction picker is a portaled sheet rendered inside the pinned zone,
// and React bubbles its touches up — a swipe on it must not move the rail.

import { fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { LightboxRail } from "./lightbox-rail";

const touch = (y: number) => ({ touches: [{ clientX: 0, clientY: y }], changedTouches: [{ clientX: 0, clientY: y }] });

function rail() {
  return render(
    <LightboxRail
      pinned={
        <div data-testid="pinned">
          byline
          {createPortal(<div data-testid="picker">picker</div>, document.body)}
        </div>
      }
      comments={<div>comments</div>}
    />,
  );
}
const handle = () => screen.getByRole("button", { name: /expand comments|collapse details/i });

describe("LightboxRail drag zones", () => {
  // The rail remembers its position for the session; each case starts at peek.
  beforeEach(() => sessionStorage.clear());

  it("a drag up on the pinned zone expands the rail", () => {
    rail();
    const zone = screen.getByTestId("pinned").parentElement as HTMLElement;
    fireEvent.touchStart(zone, touch(300));
    fireEvent.touchEnd(zone, touch(200));
    expect(handle()).toHaveAccessibleName("Collapse details");
  });

  it("a drag on the portaled picker inside it leaves the rail alone", () => {
    rail();
    const picker = screen.getByTestId("picker");
    fireEvent.touchStart(picker, touch(300));
    fireEvent.touchEnd(picker, touch(200));
    expect(handle()).toHaveAccessibleName("Expand comments");
  });

  it("a tap on the portaled picker does not expand the peeking rail", () => {
    rail();
    fireEvent.click(screen.getByTestId("picker"));
    expect(handle()).toHaveAccessibleName("Expand comments");
  });

  it("a tap on the sheet's own non-interactive area does", () => {
    rail();
    fireEvent.click(screen.getByTestId("pinned"));
    expect(handle()).toHaveAccessibleName("Collapse details");
  });

});
