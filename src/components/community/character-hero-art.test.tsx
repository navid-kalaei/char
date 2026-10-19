// The public character hero's art column. Pinned here:
// - the strip reads thumbs → "+N", with the door in the terminator seat and
//   its count covering exactly what it hides (the static guard checks the
//   ORDER of the JSX; this checks the arithmetic and the wiring);
// - the generate door is a link under the column, there with an EMPTY gallery
//   (owner call: not a seat in the strip — see the component header);
// - a strip tile opens the viewer ON that image — index 0 is the portrait, so
//   every gallery image is offset by one. Getting that off by one shows the
//   wrong picture, which no typecheck can see;
// - the viewer's action row is the SAME SHAPE on every image: the generate
//   door always, "Open image page" only where a page exists. The first cut
//   gave the portrait no row at all, which read as a bug (owner call).
// - the PHONE banner (`CharacterHeroBanner`) opens that same viewer on the
//   same pictures with the same row — before M-14 it could not be opened.

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  CharacterHeroArt,
  CharacterHeroBanner,
  type GenerateDoor,
  type HeroImage,
} from "./character-hero-art";

const AVATAR = "/api/avatars/kayla.png";
const DOOR: GenerateDoor = { href: "/studio/abc123", label: "Generate an image" };

const image = (n: number): HeroImage => ({
  publicId: `img${n}`,
  viewUrl: `/img/hash-${n}?view=1`,
  tileUrl: `/img/hash-${n}?tile=1`,
});
const images = (count: number) => Array.from({ length: count }, (_, i) => image(i + 1));

function art(count: number) {
  return render(
    <CharacterHeroArt avatarUrl={AVATAR} name="Kayla Brandt" images={images(count)} door={DOOR} />,
  );
}

/** The viewer's live image — the lightbox portals out, so query the document. */
function shown(): string | null {
  // The viewer is a carousel: the neighbours are mounted too, so "the image
  // on screen" is the CURRENT slide's.
  return (
    screen
      .getByRole("dialog")
      .querySelector('[data-slot="carousel-item"][aria-current="true"] img')
      ?.getAttribute("src") ?? null
  );
}
const dialog = () => within(screen.getByRole("dialog"));

describe("CharacterHeroArt", () => {
  it("keeps the generate link with an empty gallery, and the portrait still expands", () => {
    art(0);
    expect(screen.queryByRole("button", { name: /^Gallery image/ })).toBeNull();
    expect(screen.getByRole("link", { name: DOOR.label })).toHaveAttribute("href", DOOR.href);
    fireEvent.click(screen.getByRole("button", { name: "View Kayla Brandt full size" }));
    expect(shown()).toBe(AVATAR);
  });

  it("shows every image when they fit, no +N, and the door AFTER the strip", () => {
    const { container } = art(4);
    expect(screen.getAllByRole("button", { name: /^Gallery image/ })).toHaveLength(4);
    expect(screen.queryByRole("button", { name: /^View all/ })).toBeNull();
    // The link hangs under the column — never a cell in the row.
    const row = [...container.querySelectorAll<HTMLElement>("a, button")];
    const door = screen.getByRole("link", { name: DOOR.label });
    const lastThumb = screen.getByRole("button", { name: "Gallery image 4 of 4" });
    expect(row.indexOf(door)).toBeGreaterThan(row.indexOf(lastThumb));
  });

  it("keeps +N in the terminator seat and counts what it hides", () => {
    const { container } = art(9);
    const thumbs = screen.getAllByRole("button", { name: /^Gallery image/ });
    // Four seats: three thumbs, +N.
    expect(thumbs).toHaveLength(3);
    const door = screen.getByRole("button", { name: "View all 9 gallery images" });
    expect(door).toHaveTextContent("+6");
    const row = [...container.querySelectorAll<HTMLElement>("a, button")];
    const lastThumb = thumbs.at(-1);
    expect(lastThumb).toBeDefined();
    expect(row.indexOf(door)).toBeGreaterThan(row.indexOf(lastThumb ?? door));
  });

  it("opens the viewer on the tapped image, not one off", () => {
    art(5);
    // The second tile is gallery image 2 — lightbox index 2, past the portrait.
    fireEvent.click(screen.getByRole("button", { name: "Gallery image 2 of 5" }));
    // The open view is the 1200 px WebP tier, never the master.
    expect(shown()).toBe("/img/hash-2?view=1");
  });

  it("opens +N on the first image it was hiding", () => {
    art(9);
    fireEvent.click(screen.getByRole("button", { name: "View all 9 gallery images" }));
    // The open view is the 1200 px WebP tier, never the master.
    expect(shown()).toBe("/img/hash-4?view=1");
  });

  it("shows the same action row on the portrait and on a published image", () => {
    art(2);
    // The portrait: the generate door, and nothing claiming a page it lacks.
    fireEvent.click(screen.getByRole("button", { name: "View Kayla Brandt full size" }));
    expect(dialog().getByRole("link", { name: /Generate an image/ })).toHaveAttribute("href", DOOR.href);
    expect(dialog().queryByRole("link", { name: /Open image page/ })).toBeNull();
    // Page to gallery image 1: the door stays, the image's own page joins it.
    fireEvent.click(dialog().getByRole("button", { name: "Next image" }));
    expect(shown()).toBe("/img/hash-1?view=1");
    expect(dialog().getByRole("link", { name: /Generate an image/ })).toHaveAttribute("href", DOOR.href);
    expect(dialog().getByRole("link", { name: /Open image page/ })).toHaveAttribute("href", "/i/img1");
  });
});

describe("CharacterHeroBanner", () => {
  it("opens the viewer on the portrait and pages the same gallery with the same row", () => {
    render(<CharacterHeroBanner avatarUrl={AVATAR} name="Kayla Brandt" images={images(2)} door={DOOR} />);
    fireEvent.click(screen.getByRole("button", { name: "View Kayla Brandt full size" }));
    expect(shown()).toBe(AVATAR);
    expect(dialog().getByRole("link", { name: /Generate an image/ })).toHaveAttribute("href", DOOR.href);
    expect(dialog().queryByRole("link", { name: /Open image page/ })).toBeNull();
    fireEvent.click(dialog().getByRole("button", { name: "Next image" }));
    expect(shown()).toBe("/img/hash-1?view=1");
    expect(dialog().getByRole("link", { name: /Open image page/ })).toHaveAttribute("href", "/i/img1");
  });

  it("still expands with an empty gallery, without paging", () => {
    render(<CharacterHeroBanner avatarUrl={AVATAR} name="Kayla Brandt" images={[]} door={DOOR} />);
    fireEvent.click(screen.getByRole("button", { name: "View Kayla Brandt full size" }));
    expect(shown()).toBe(AVATAR);
    expect(dialog().queryByRole("button", { name: "Next image" })).toBeNull();
  });
});
