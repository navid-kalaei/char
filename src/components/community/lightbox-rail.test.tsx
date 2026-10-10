// The phone rail's drag zones react only to a touch that starts in their own
// DOM: the reaction picker is a portaled sheet rendered inside the pinned zone,
// and React bubbles its touches up — a swipe on it must not move the rail.

import { fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vitest";
import { LightboxRail } from "./lightbox-rail";
import { LIGHTBOX_PAGE } from "./lightbox-touch";

let pathname = "/images/a";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

const touch = (y: number) => ({ touches: [{ clientX: 0, clientY: y }], changedTouches: [{ clientX: 0, clientY: y }] });

function rail(expandable?: boolean) {
  return render(
    <LightboxRail
      expandable={expandable}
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

// M-27: a sheet dragged up once reopened up on every later image, from
// anywhere — a sliver of picture over an empty sheet.
describe("LightboxRail position", () => {
  const expand = () => fireEvent.click(screen.getByTestId("pinned"));

  it("a fresh open is peek, even after a sheet was dragged up", () => {
    const first = rail();
    expand();
    expect(handle()).toHaveAccessibleName("Collapse details");
    first.unmount();
    rail();
    expect(handle()).toHaveAccessibleName("Expand comments");
  });

  it("a swipe carries 'up' to the page it lands on, and only that page", () => {
    const first = rail();
    expand();
    pathname = "/images/a";
    window.dispatchEvent(new CustomEvent(LIGHTBOX_PAGE, { detail: "/images/b" }));
    first.unmount();
    pathname = "/images/b";
    const second = rail();
    expect(handle()).toHaveAccessibleName("Collapse details");
    // Consumed: leaving and opening the same image again starts at peek.
    second.unmount();
    rail();
    expect(handle()).toHaveAccessibleName("Expand comments");
  });

  it("a swipe whose page never mounts carries nothing elsewhere", () => {
    const first = rail();
    expand();
    window.dispatchEvent(new CustomEvent(LIGHTBOX_PAGE, { detail: "/images/b" }));
    first.unmount();
    pathname = "/images/c";
    rail();
    expect(handle()).toHaveAccessibleName("Expand comments");
  });

  it("a non-expandable sheet has no handle and a tap leaves it at peek", () => {
    rail(false);
    expect(screen.queryByRole("button", { name: /expand comments|collapse details/i })).toBeNull();
    expand();
    expect(screen.getByText("comments").parentElement).toHaveClass("max-lg:hidden");
  });
});
