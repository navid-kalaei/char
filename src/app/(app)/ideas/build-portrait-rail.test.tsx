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
import { BuildReadyPortrait } from "./build-ready-portrait";

const CHAR_REF = "chr-sander";

function image(n: number): GeneratedImageView {
  return {
    id: `img-${n}`,
    hash: `hash-${n}`,
    url: `/img/hash-${n}`,
    tileUrl: `/img/hash-${n}?tile=1`,
    viewUrl: `/img/hash-${n}?view=1`,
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
    avatarFor: [],
    anchor: null,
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
    // A rail cell is a thumb: the tile tier, never the master.
    expect(shown[0]?.querySelector("img")).toHaveAttribute("src", "/img/hash-40?tile=1");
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

// A queued batch PARKED behind a brake is not rendering (2026-09-17). The row
// knows the difference (`waiting`); before this the rail spun and said
// "rendering 2…" through a 60-second rate-limit window, so eight seconds of
// real work and a minute in a penalty box looked identical.
describe("a parked batch says it is waiting, not rendering", () => {
  const parked = (waiting: CreatorBuildDetailWire["portraitBatch"]) => {
    const d = detail("hash-1");
    return { ...d, portraitBatch: waiting };
  };

  it("names the brake and the wait on the rail's in-flight cell and its button", () => {
    renderRail(
      parked({
        status: "queued",
        requested: 2,
        delivered: 0,
        failure: null,
        waiting: { reason: "rate_limited", sec: 47 },
      }),
      images(1),
    );
    expect(screen.getAllByText(/waiting ~47s — you’ve hit the per-minute render limit/)).not.toHaveLength(0);
    expect(screen.queryByText(/rendering/i)).toBeNull();
  });

  it("says the queue is full for the global cap, and stops the spinner", () => {
    const { container } = renderRail(
      parked({
        status: "queued",
        requested: 2,
        delivered: 1,
        failure: null,
        waiting: { reason: "busy", sec: 15 },
      }),
      images(1),
    );
    expect(screen.getAllByText(/waiting ~15s — the image queue is full/)).not.toHaveLength(0);
    expect(container.querySelector(".animate-spin")).toBeNull();
  });

  it("still says rendering while the batch is genuinely working", () => {
    renderRail(
      parked({ status: "queued", requested: 2, delivered: 0, failure: null, waiting: null }),
      images(1),
    );
    expect(screen.getAllByText(/rendering/i)).not.toHaveLength(0);
    expect(screen.queryByText(/waiting/i)).toBeNull();
  });
});

// The Ready card's strip is the surface the report was about: its placeholder
// tiles pulsed for the whole rate-limit window. Same wire field, same sentence.
describe("the Ready card's portrait strip", () => {
  const readyCard = (
    waiting: CreatorBuildDetailWire["portraitBatch"],
    imgs: GeneratedImageView[] = images(2),
  ) => {
    const base = detail("hash-1");
    return render(
      <BuildReadyPortrait
        detail={{
          ...base,
          portraitBatch: waiting,
          character: { ...base.character, name: "Sander Yeo" },
        }}
        characterRef={CHAR_REF}
        images={imgs}
        imagesError={false}
        orderingPortraits={false}
        onOrderPortraits={vi.fn()}
        onChoosePortrait={vi.fn()}
        sheetHref="/ideas/idea-1/cast/mbr-1"
      />,
    );
  };

  it("says why it is waiting and holds the tiles still", () => {
    const { container } = readyCard({
      status: "queued",
      requested: 2,
      delivered: 0,
      failure: null,
      waiting: { reason: "rate_limited", sec: 52 },
    });
    expect(screen.getByText(/waiting ~52s — you’ve hit the per-minute render limit/)).toBeInTheDocument();
    // The shared PendingImageTile holds its spinner STILL while parked.
    expect(container.querySelector(".animate-spin")).toBeNull();
    expect(screen.getAllByLabelText("Waiting to generate image").length).toBeGreaterThan(0);
  });

  it("pulses and stays quiet while the batch is genuinely rendering", () => {
    const { container } = readyCard({
      status: "queued",
      requested: 2,
      delivered: 0,
      failure: null,
      waiting: null,
    });
    expect(screen.queryByText(/waiting/i)).toBeNull();
    expect(container.querySelector(".animate-spin")).not.toBeNull();
    expect(screen.getAllByLabelText("Generating image").length).toBeGreaterThan(0);
  });

  // The order is the app's, not this strip's: arriving → here → the door to all
  // of them. "+N" used to be emitted BEFORE the placeholders, so ordering a
  // batch shoved the overflow tile into the middle of the row (2026-09-17).
  it("keeps +N in the terminator seat while a batch renders, placeholders leading", () => {
    readyCard(
      { status: "queued", requested: 2, delivered: 0, failure: null, waiting: null },
      images(6),
    );
    const overflow = screen.getByRole("button", { name: /see all 6 portraits/i });
    const row = overflow.parentElement;
    if (!row) throw new Error("expected the strip row");
    expect(row.lastElementChild).toBe(overflow);

    const cells = Array.from(row.children);
    const firstThumb = cells.findIndex((el) => el.querySelector("img") !== null);
    const firstPending = cells.findIndex((el) => el.classList.contains("border-dashed"));
    expect(firstPending).toBeGreaterThanOrEqual(0);
    expect(firstThumb).toBeGreaterThan(firstPending);
  });
});
