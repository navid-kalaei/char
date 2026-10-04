// The stuck-skeleton bug: FadeInImage renders the <img> at opacity-0 behind a
// pulsing skeleton until `loaded` flips, and `loaded` used to flip ONLY from the
// onLoad handler. But the browser fetches the image while the SSR'd HTML parses,
// so it is routinely already `complete` by the time React hydrates and attaches
// that handler — the event never fires, and the avatar pulses forever over an
// invisible image. That was live on the chat portrait, and FadeInImage backs six
// callers (chat header, character sheet, all three Discover surfaces), so the
// same freeze was reachable anywhere an image won the race against hydration.
//
// The mount-time `complete` re-check is what closes it, and a refactor that drops
// it would look harmless. So this asserts the DOM in both worlds: already-complete
// (no event will ever come) and not-yet-complete (the event still does the work).

import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FadeInImage } from "./fade-in-image";

afterEach(cleanup);

/** Force img.complete for the whole element class — jsdom never really loads. */
function setComplete(value: boolean): void {
  Object.defineProperty(HTMLImageElement.prototype, "complete", {
    configurable: true,
    get: () => value,
  });
}

afterEach(() => setComplete(false));

const skeleton = (c: HTMLElement) => c.querySelector(".animate-pulse");

describe("FadeInImage — an image that loaded before hydration still shows", () => {
  it("clears the skeleton on mount when the image is ALREADY complete", () => {
    setComplete(true);
    const { container } = render(<FadeInImage src="/api/avatars/x" alt="Ada" />);

    // No onLoad will ever fire for this image; the mount check must do it.
    expect(skeleton(container)).toBeNull();
    expect(screen.getByAltText("Ada").className).toContain("opacity-100");
  });

  it("still shows the skeleton while the image is genuinely pending", () => {
    setComplete(false);
    const { container } = render(<FadeInImage src="/api/avatars/x" alt="Ada" />);

    expect(skeleton(container)).not.toBeNull();
    expect(screen.getByAltText("Ada").className).toContain("opacity-0");
  });

  it("reveals the image when onLoad fires normally", () => {
    setComplete(false);
    const { container } = render(<FadeInImage src="/api/avatars/x" alt="Ada" />);

    fireEvent.load(screen.getByAltText("Ada"));

    expect(skeleton(container)).toBeNull();
    expect(screen.getByAltText("Ada").className).toContain("opacity-100");
  });

  it("clears the skeleton on error too, so a broken image never pulses forever", () => {
    setComplete(false);
    const { container } = render(<FadeInImage src="/api/avatars/gone" alt="Ada" />);

    fireEvent.error(screen.getByAltText("Ada"));

    expect(skeleton(container)).toBeNull();
  });
});

// VT-120: a character created without an avatar rendered the browser's
// broken-image glyph in the chat room. `fallback` replaces the image when there
// is no src (no request at all), when the load errors, and when it ALREADY
// failed before hydration — the case no onError will ever report.
describe("FadeInImage — fallback for missing art", () => {
  function setNaturalWidth(value: number): void {
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
      configurable: true,
      get: () => value,
    });
  }
  afterEach(() => setNaturalWidth(0));

  const fallback = <span data-testid="fallback">AD</span>;

  it("renders the fallback, and no <img>, when src is null", () => {
    const { container } = render(<FadeInImage src={null} alt="Ada" fallback={fallback} />);
    expect(screen.getByTestId("fallback")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("swaps to the fallback when the load errors", () => {
    setComplete(false);
    render(<FadeInImage src="/api/avatars/gone" alt="Ada" fallback={fallback} />);
    fireEvent.error(screen.getByAltText("Ada"));
    expect(screen.getByTestId("fallback")).toBeInTheDocument();
    expect(screen.queryByAltText("Ada")).toBeNull();
  });

  it("swaps to the fallback when the load failed BEFORE hydration (complete, no pixels)", () => {
    setComplete(true);
    setNaturalWidth(0);
    render(<FadeInImage src="/api/avatars/gone" alt="Ada" fallback={fallback} />);
    expect(screen.getByTestId("fallback")).toBeInTheDocument();
  });

  it("keeps an image that loaded before hydration (complete, has pixels)", () => {
    setComplete(true);
    setNaturalWidth(640);
    render(<FadeInImage src="/api/avatars/x" alt="Ada" fallback={fallback} />);
    expect(screen.getByAltText("Ada").className).toContain("opacity-100");
    expect(screen.queryByTestId("fallback")).toBeNull();
  });
});
