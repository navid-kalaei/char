// Pins the memory door's rule-13 contract (audit H6/H7): the header count badge is
// the LIVE entity count, a null count (loading or FAILED fetch) renders no number
// — never a fake 0 — and the scene line is absent, not empty, with no scene.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { sceneLine } from "@/lib/memory/remember-fact";
import { GalleryFilmstrip, MemoryButton, MobileArtHeader, PortraitPanel, SceneChip } from "./chat-header";

vi.mock("next/navigation", () => ({ useRouter: () => ({ back: vi.fn(), push: vi.fn() }) }));

function renderButton(props: Partial<React.ComponentProps<typeof MemoryButton>> = {}) {
  return render(
    <MemoryButton count={null} loreError={false} loreCount={0} open={false} onClick={vi.fn()} {...props} />
  );
}

describe("MemoryButton", () => {
  it("desktop: labelled, with the live count as its badge", () => {
    renderButton({ count: 12 });
    const btn = screen.getByRole("button", { name: "Memory — 12 remembered" });
    expect(btn).toHaveTextContent("Memory");
    expect(screen.getByTestId("memory-count")).toHaveTextContent("12");
  });

  it("a failed/loading fetch (null) shows no number — never 0", () => {
    renderButton({ count: null });
    expect(screen.queryByTestId("memory-count")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Memory" })).not.toHaveTextContent("0");
  });

  it("a loaded empty memory is an honest 0, distinct from a failure", () => {
    renderButton({ count: 0 });
    expect(screen.getByTestId("memory-count")).toHaveTextContent("0");
  });

  it("mobile scrim: icon only, same badge, lore failure still named", () => {
    renderButton({ count: 3, variant: "scrim", loreError: true });
    const btn = screen.getByRole("button", { name: "Memory — 3 remembered · couldn’t load lore" });
    expect(btn).not.toHaveTextContent("Memory");
    expect(screen.getByTestId("memory-count")).toHaveTextContent("3");
  });
});

describe("scene chip", () => {
  it("sceneLine joins location and time, and is null with nothing to say", () => {
    expect(sceneLine({ location: "Skerry Point lighthouse", time: "night" })).toBe(
      "Skerry Point lighthouse · night"
    );
    expect(sceneLine({ location: "The docks" })).toBe("The docks");
    expect(sceneLine({ location: "  ", time: "" })).toBeNull();
    expect(sceneLine(null)).toBeNull();
  });

  it("is a button that opens memory", () => {
    const onClick = vi.fn();
    render(<SceneChip line="Skerry Point lighthouse · night" onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: /Skerry Point lighthouse · night/ }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("filmstrip ✨ tile (audit I3)", () => {
  it("is a labelled action that flips the composer bar, not an empty slot", () => {
    const onGenerate = vi.fn();
    render(
      <GalleryFilmstrip
        images={[]}
        unseenIds={new Set()}
        pending={1}
        onOpenImage={vi.fn()}
        onOpenAll={vi.fn()}
        onGenerate={onGenerate}
      />
    );
    const tile = screen.getByRole("button", { name: "Generate an image" });
    expect(tile).toHaveTextContent("Make image");
    expect(tile.className).not.toContain("border-dashed");
    fireEvent.click(tile);
    expect(onGenerate).toHaveBeenCalledTimes(1);
  });

  // The owner call of 2026-08-01, made on the studio library strip: "+N" is an
  // EMPTY dashed card, never a thumb under a scrim — a scrimmed image still
  // reads as "an image" and gives no clue that tapping it opens the gallery.
  // This strip shipped the rejected version until 2026-09-17.
  it("closes the row with an empty dashed +N card, not a scrimmed thumb", () => {
    const img = (n: number) =>
      ({ id: `img-${n}`, url: `/img/hash-${n}`, tileUrl: `/img/hash-${n}?tile=1` }) as React.ComponentProps<
        typeof GalleryFilmstrip
      >["images"][number];
    render(
      <GalleryFilmstrip
        images={[img(1), img(2), img(3), img(4), img(5)]}
        unseenIds={new Set()}
        pending={0}
        onOpenImage={vi.fn()}
        onOpenAll={vi.fn()}
        onGenerate={vi.fn()}
      />
    );
    const all = screen.getByRole("button", { name: "View all 5 images" });
    expect(all).toHaveTextContent("+3");
    expect(all.querySelector("img")).toBeNull();
    expect(all.className).toContain("border-dashed");
    // Strip cells are thumbs: the tile tier, never the master.
    const srcs = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs.length).toBeGreaterThan(0);
    expect(srcs.every((s) => s?.endsWith("?tile=1"))).toBe(true);
  });
});

describe("MobileArtHeader", () => {
  const base = {
    name: "A very long character name that must truncate",
    avatarPath: "/a.png",
    onOpenSheet: vi.fn(),
    controls: null,
    titleSlot: <span>{"A very long chat title"}</span>,
  };
  const art = (c: HTMLElement) => c.querySelector("img");

  it("anchors the crop on the default focal point, not the old 20% (M1)", () => {
    const { container } = render(<MobileArtHeader {...base} avatarFocalY={null} />);
    expect(art(container)?.style.objectPosition).toBe("50% 35%");
    expect(art(container)?.className).not.toContain("center_20%");
  });

  it("uses the saved focal point when set", () => {
    const { container } = render(<MobileArtHeader {...base} avatarFocalY={0.62} />);
    expect(art(container)?.style.objectPosition).toBe("50% 62%");
  });

  it("the gallery pill sits in flow beside a shrinkable title column (M3)", () => {
    render(
      <MobileArtHeader {...base} avatarFocalY={null} galleryPill={<button type="button">{"Gallery"}</button>} />,
    );
    const pillSlot = screen.getByRole("button", { name: "Gallery" }).parentElement;
    const titleCol = screen.getByText("A very long chat title").parentElement;
    // Siblings in one flex row: the title column takes the rest (min-w-0 so the
    // name truncates) and the pill never shrinks under it.
    expect(pillSlot?.parentElement).toBe(titleCol?.parentElement);
    expect(pillSlot).toHaveClass("shrink-0");
    expect(titleCol).toHaveClass("min-w-0", "flex-1");
    expect(pillSlot?.parentElement).not.toHaveClass("pr-24");
  });
});

describe("art header tiers", () => {
  // Both headers draw the art across a 300–400 px column / a full-width 210 px
  // strip: past the tile band, so they take the 1200 px VIEW tier ("ambiguous →
  // larger"), never the multi-MB master and never a smaller derivative.
  it("the desktop portrait panel and the mobile strip render the 1200 px view tier", () => {
    const { container, unmount } = render(
      <PortraitPanel name="Sander Yeo" avatarPath="/api/avatars/card-1" avatarFocalY={null} summary="" tags={[]} onOpenSheet={vi.fn()} />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/avatars/card-1?s=1200");
    unmount();
    const mobile = render(
      <MobileArtHeader name="Sander Yeo" avatarPath="/api/avatars/card-1" avatarFocalY={null} onOpenSheet={vi.fn()} controls={null} titleSlot={null} />,
    );
    expect(mobile.container.querySelector("img")?.getAttribute("src")).toBe("/api/avatars/card-1?s=1200");
  });
});

describe("character sheet doors (audit S1/C1)", () => {
  it("desktop portrait: ONE button carrying a 'View character' overlay; tags are plain text", () => {
    const onOpenSheet = vi.fn();
    const { container } = render(
      <PortraitPanel
        name="Sander Yeo"
        avatarPath="/a.png"
        avatarFocalY={null}
        summary="Keeps the light"
        tags={["drift-mail", "quiet-uncanny", "coastal-isolation", "bottle-catalogue", "lighthouse-keeper"]}
        onOpenSheet={onOpenSheet}
      />
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(screen.getByTestId("portrait-overlay")).toHaveTextContent("View character");
    // C1: no chip pretends to be a link — and a link could not live in the button.
    expect(container.querySelector("a")).toBeNull();
    expect(screen.getByTestId("portrait-tags")).toHaveTextContent(
      "drift-mail · quiet-uncanny · coastal-isolation · bottle-catalogue"
    );
    expect(screen.getByTestId("portrait-tags")).not.toHaveTextContent("lighthouse-keeper");
    fireEvent.click(screen.getByRole("button", { name: "Sander Yeo — view character sheet" }));
    expect(onOpenSheet).toHaveBeenCalledTimes(1);
  });

  it("mobile scrim: a persistent About pill beside the name opens the sheet", () => {
    const onOpenSheet = vi.fn();
    render(
      <MobileArtHeader
        name="Sander Yeo"
        avatarPath="/a.png"
        avatarFocalY={null}
        onOpenSheet={onOpenSheet}
        controls={null}
        titleSlot={null}
      />
    );
    const pill = screen.getByRole("button", { name: "About Sander Yeo" });
    expect(pill).toHaveTextContent("About");
    // 44px on touch without growing the scrim row.
    expect(pill).toHaveClass("pointer-coarse:min-h-11", "pointer-coarse:-my-2");
    fireEvent.click(pill);
    expect(onOpenSheet).toHaveBeenCalledTimes(1);
  });
});

// VT-120: a character created without an avatar has a null avatarPath. The
// portrait surfaces show the initials placeholder and never request the 404.
describe("no avatar (VT-120)", () => {
  it("desktop portrait shows initials, not an <img>", () => {
    const { container } = render(
      <PortraitPanel name="Ines Arda" avatarPath={null} avatarFocalY={null} summary="" tags={[]} onOpenSheet={vi.fn()} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("IN");
  });

  it("mobile art header shows initials, not an <img>", () => {
    const { container } = render(
      <MobileArtHeader name="Ines Arda" avatarPath={null} avatarFocalY={null} onOpenSheet={vi.fn()} controls={null} titleSlot={null} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("IN");
  });
});

describe("private chat states", () => {
  it("MemoryButton: stays visible, says it is off, and never fires onClick", () => {
    const onClick = vi.fn();
    renderButton({ privateChat: true, count: 5, onClick });
    const btn = screen.getByRole("button", { name: "Memory — off in private chats" });
    expect(btn).toHaveAttribute("aria-disabled", "true");
    expect(btn).toHaveAttribute("title", "Off in private chats");
    // No count badge: there is nothing remembered to count.
    expect(screen.queryByTestId("memory-count")).not.toBeInTheDocument();
    fireEvent.click(btn);
    // The reason opens on tap (a native disabled button would swallow it), with the Why link.
    expect(screen.getByRole("status")).toHaveTextContent("Off in private chats");
    expect(screen.getByRole("link", { name: "Why?" })).toHaveAttribute("href", "/privacy#memory");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("GalleryFilmstrip: a disabled Make image tile with the reason, no thumbs, no +N", () => {
    const onGenerate = vi.fn();
    render(
      <GalleryFilmstrip
        images={[]}
        unseenIds={new Set()}
        pending={0}
        onOpenImage={vi.fn()}
        onOpenAll={vi.fn()}
        onGenerate={onGenerate}
        disabledReason="Images aren’t available in private chats."
      />,
    );
    const tile = screen.getByRole("button", { name: "Generate an image" });
    expect(tile).toHaveAttribute("aria-disabled", "true");
    expect(tile).toHaveAttribute("title", "Images aren’t available in private chats.");
    fireEvent.click(tile);
    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Images aren’t available in private chats.");
  });
});
