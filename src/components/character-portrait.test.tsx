// Pitfall 2 of image-derivatives-webp-2026-10-18.md §4.7: one `src` used to
// feed BOTH the grid art and the full-screen viewer, so switching a grid to the
// 400 px avatar tile would have put a 400 px upscale in the lightbox — worse
// than the master it replaced, and invisible to every suite. `lightboxSrc`
// splits the two; this pins that the split holds and that the default (no
// `lightboxSrc`) still opens whatever the grid shows.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CharacterPortrait } from "./character-portrait";

/** The viewer's live image — the lightbox portals out, so query the document. */
function shown(): string | null {
  return (
    screen
      .getByRole("dialog")
      .querySelector('[data-slot="carousel-item"][aria-current="true"] img')
      ?.getAttribute("src") ?? null
  );
}

const TILE = "/api/avatars/card-1?s=400";
const MASTER = "/api/avatars/card-1";
/** The corner expand control (the library grid's only door into the viewer). */
const expand = () => fireEvent.click(screen.getByRole("button", { name: "View full image" }));

describe("CharacterPortrait tiers", () => {
  it("the grid img renders `src` (the tile) and the lightbox opens `lightboxSrc` (the master)", () => {
    render(<CharacterPortrait src={TILE} lightboxSrc={MASTER} name="Mira" fallback="MI" />);
    expect(screen.getByRole("img", { name: "Mira" })).toHaveAttribute("src", TILE);
    expand();
    expect(shown()).toBe(MASTER);
  });

  it("without `lightboxSrc` the viewer opens the grid's own `src`", () => {
    render(<CharacterPortrait src={MASTER} name="Mira" fallback="MI" />);
    expand();
    expect(shown()).toBe(MASTER);
  });

  it("tapToExpand: the whole artwork is the door, to the same `lightboxSrc`", () => {
    render(<CharacterPortrait src={TILE} lightboxSrc={MASTER} name="Mira" fallback="MI" tapToExpand />);
    fireEvent.click(screen.getByRole("button", { name: "View Mira full size" }));
    expect(shown()).toBe(MASTER);
  });

  it("a gallery outranks both: the viewer opens the gallery's full-size url at `index`", () => {
    render(
      <CharacterPortrait
        src={TILE}
        lightboxSrc={MASTER}
        name="Mira"
        fallback="MI"
        gallery={{ urls: [MASTER, "/img/h2?view=1"], index: 1 }}
      />,
    );
    expand();
    expect(shown()).toBe("/img/h2?view=1");
  });
});
