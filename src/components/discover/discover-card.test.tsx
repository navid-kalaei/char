// The Discover card's art is a TILE: the card only cycles its frames, it never
// opens a viewer (the /c/ page it links to owns the open view), so the
// character's own portrait — frame 0, the one every card fetches on first
// load — asks for the 400 px avatar derivative. The 2×2 spotlight outgrows
// that band and takes the 1200 px VIEW tier, never the master. The wire shape
// carries the MASTER path; the tier is applied here, at the render site.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DiscoverCard, type DiscoverCardData } from "./discover-card";

const card: DiscoverCardData = {
  id: "pub1",
  name: "Mira",
  avatarPath: "/api/public-avatars/card-1",
  blurb: "",
  tags: [],
  saved: false,
  href: "/start/pub1",
  characterHref: "/c/pub1",
  gallery: { images: [], total: 0 },
};

const art = () => screen.getByRole("img", { name: "Mira" }).getAttribute("src");

describe("DiscoverCard avatar tier", () => {
  it("a grid card's portrait is the 400 px tile", () => {
    render(<DiscoverCard {...card} />);
    expect(art()).toBe("/api/public-avatars/card-1?s=400");
  });

  it("the spotlight's portrait is the 1200 px view tier (its box outgrows the tile), never the master", () => {
    render(<DiscoverCard {...card} spotlight />);
    expect(art()).toBe("/api/public-avatars/card-1?s=1200");
  });
});
