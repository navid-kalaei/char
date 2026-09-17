// The sheet's portrait rail (audit B9). Pinned here:
// - the candidate grid shows at most RAIL_VISIBLE_MAX thumbs, the current pick
//   first, with "all N in the Studio" past the cap — every render is still kept
//   server-side, only the visible count is capped;
// - state and actions (the failure block, the look line) render ABOVE the
//   grid, so a long grid can never push them out of reach.

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CreatorBuildDetailWire } from "@/lib/characters/creator-schema";
import type { GeneratedImageView } from "@/lib/validators";
import { studioUrl } from "@/lib/app-urls";
import { BuildPortraitRail, RAIL_VISIBLE_MAX } from "./build-portrait-rail";

const CHAR_REF = "chr-sander";

function image(n: number): GeneratedImageView {
  return {
    id: `img-${n}`,
    hash: `hash-${n}`,
    url: `/img/hash-${n}`,
    tileUrl: `/img/hash-${n}?tile=1`,
    modelId: "m",
    modelName: null,
    priceMicroPerImage: 10_000,
    prompt: "p",
    negative: null,
    explicit: false,
    characterRef: CHAR_REF,
    subjectRef: CHAR_REF,
    subjectName: "Sander Yeo",
    createdAt: n,
    published: null,
  };
}

const images = (count: number) => Array.from({ length: count }, (_, i) => image(i + 1));

const at = 1;
function detail(
  avatarHash: string,
  portrait: { state: "done" | "failed"; error?: string } = { state: "done" },
): CreatorBuildDetailWire {
  // Only the fields the rail reads; the rest of the wire is irrelevant here.
  return {
    memberRef: "mbr-1",
    characterRef: CHAR_REF,
    sections: {
      identity: { state: "done", at },
      description: { state: "done", at },
      personality: { state: "done", at },
      story: { state: "done", at },
      lore: { state: "done", at },
      voice: { state: "done", at },
      portrait: { ...portrait, at },
    },
    look: "grey eyes, weather-worn hands",
    visualPinned: false,
    charge: "settled",
    portraitBatch: null,
    character: { pronouns: "he/him", avatarUrl: `/img/${avatarHash}`, avatarHash },
    estimate: { portraitBatchMicro: 20_000 },
  } as unknown as CreatorBuildDetailWire;
}

function renderRail(d: CreatorBuildDetailWire, imgs: GeneratedImageView[]) {
  return render(
    <BuildPortraitRail
      detail={d}
      images={imgs}
      orderingPortraits={false}
      busyRetry={false}
      onSaveLook={vi.fn(() => Promise.resolve())}
      onOrder={vi.fn()}
      onChoose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
}

const candidates = () => screen.getAllByRole("button", { name: /avatar/i });

describe("the portrait rail caps its visible candidates (B9)", () => {
  it("shows 6 of 40, the pick first, and links to all 40 in the Studio", () => {
    renderRail(detail("hash-40"), images(40));
    expect(RAIL_VISIBLE_MAX).toBe(6);
    const shown = candidates();
    expect(shown).toHaveLength(6);
    expect(shown[0]).toHaveAccessibleName("Current avatar");
    expect(shown[0]?.querySelector("img")).toHaveAttribute("src", "/img/hash-40");
    const all = screen.getByRole("link", { name: /all 40 in the Studio/ });
    expect(all).toHaveAttribute("href", studioUrl(CHAR_REF));
  });

  it("shows all 5 of 5 and no Studio overflow link", () => {
    renderRail(detail("hash-3"), images(5));
    expect(candidates()).toHaveLength(5);
    expect(candidates()[0]).toHaveAccessibleName("Current avatar");
    expect(screen.queryByRole("link", { name: /in the Studio/ })).not.toBeInTheDocument();
  });

  it("gives every thumb intrinsic dimensions (no layout shift)", () => {
    const { container } = renderRail(detail("hash-1"), images(3));
    for (const img of container.querySelectorAll("img")) {
      expect(img).toHaveAttribute("width");
      expect(img).toHaveAttribute("height");
    }
  });

  it("puts the failure block and the look line ABOVE the grid", () => {
    renderRail(detail("hash-1", { state: "failed", error: "generation_failed" }), images(40));
    const failure = screen.getByRole("alert");
    expect(failure).toHaveTextContent(/didn’t render/);
    const firstThumb = candidates()[0];
    const look = screen.getByRole("textbox", { name: "Look line" });
    for (const above of [failure, look]) {
      expect(
        above.compareDocumentPosition(firstThumb as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });
});
