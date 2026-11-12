// Audit P3 (I1/I2): inside the chat room generation happens IN PLACE. The
// gallery's Generate tile and its lightbox pill are doors to the composer bar
// (`visualize` / `regenerate`), never links — the studio is reachable only
// through the explicit "Open in Studio ↗" links.

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GalleryDoor, GalleryPanel, MobileGalleryPill } from "./gallery-panel";
import type { GeneratedImageView } from "@/lib/validators";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/chats/abc",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const STUDIO = "/studio/k8u8tjrpe38j";

const PROMPT = "a lighthouse at dusk";
const image: GeneratedImageView = {
  id: "img1",
  hash: "a".repeat(64),
  url: `/img/${"a".repeat(64)}`,
  tileUrl: `/img/${"a".repeat(64)}?tile=1`,
  viewUrl: `/img/${"a".repeat(64)}?view=1`,
  modelId: "realistic",
  modelName: "Realistic",
  priceMicroPerImage: 20_000,
  prompt: PROMPT,
  negative: null,
  explicit: false,
  characterRef: "k8u8tjrpe38j",
  subjectRef: "k8u8tjrpe38j",
  subjectName: "Mirelle",
  createdAt: 1,
  published: null,
  avatarFor: [],
  anchor: null,
};

const onClose = vi.fn();
const onGenerate = vi.fn();
const onRegenerate = vi.fn();

function renderPanel() {
  return render(
    <GalleryPanel
      open
      onClose={onClose}
      characterName="Mirelle"
      characterRef="k8u8tjrpe38j"
      cardArt="/api/avatars/mirelle.png"
      currentPortrait="/api/avatars/mirelle.png"
      onUsePortrait={vi.fn()}
      onGenerate={onGenerate}
      onRegenerate={onRegenerate}
      studioHref={STUDIO}
      data={{ images: [image], error: false, loading: false, retry: vi.fn() }}
    />,
  );
}

describe("gallery generation doors (audit I1/I2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it("the Generate tile closes the panel and flips the bar — it is not a link", () => {
    renderPanel();
    const tile = screen.getByRole("button", { name: "Generate" });
    expect(tile.closest("a")).toBeNull();
    fireEvent.click(tile);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onGenerate).toHaveBeenCalledTimes(1);
    expect(onRegenerate).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("the footer keeps the studio one explicit click away", () => {
    renderPanel();
    expect(screen.getByRole("link", { name: /open in studio/i })).toHaveAttribute("href", STUDIO);
  });

  it("your image's pill regenerates HERE with its prompt; the studio is the secondary link", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /view your image 1/i }));
    const links = screen.getAllByRole("link", { name: /open in studio/i });
    expect(links.map((l) => l.getAttribute("href"))).toContain(
      `${STUDIO}?prompt=${encodeURIComponent(PROMPT)}`,
    );

    const pill = screen.getByRole("button", { name: /regenerate here/i });
    expect(pill.closest("a")).toBeNull();
    fireEvent.click(pill);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRegenerate).toHaveBeenCalledWith(image.prompt);
    expect(onGenerate).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("card art's pill makes an image from the scene, in place", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /card art/i }));
    fireEvent.click(screen.getByRole("button", { name: /view mirelle's image/i }));
    expect(screen.queryByRole("button", { name: /regenerate here/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /make an image/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onGenerate).toHaveBeenCalledTimes(1);
    expect(onRegenerate).not.toHaveBeenCalled();
  });

  it("each surface requests its tier: grid = tile, lightbox = view, Download = the master", () => {
    renderPanel();
    const cell = screen.getByRole("button", { name: /view your image 1/i });
    expect(cell.querySelector("img")).toHaveAttribute("src", image.tileUrl);
    fireEvent.click(cell);
    expect(screen.getByAltText("Your generated image")).toHaveAttribute("src", image.viewUrl);
    fireEvent.click(screen.getByRole("button", { name: "Image actions" }));
    const download = screen.getByRole("link", { name: /download/i });
    expect(download).toHaveAttribute("href", image.url);
    expect(download).toHaveAttribute("download", "mirelle-aaaaaaaa.webp");
  });

  it("card art has no view tier — its lightbox falls back to the card art itself", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /card art/i }));
    fireEvent.click(screen.getByRole("button", { name: /view mirelle's image/i }));
    expect(screen.getByAltText("Mirelle")).toHaveAttribute("src", "/api/avatars/mirelle.png");
  });
});

describe("gallery doors in a private chat", () => {
  const REASON = "Images aren’t available in private chats.";

  it("the desktop door is dimmed, never opens, and says why", () => {
    const onClick = vi.fn();
    render(<GalleryDoor count={3} unseen={1} open={false} onClick={onClick} disabledReason={REASON} />);
    const door = screen.getByRole("button", { name: "Gallery — unavailable in private chats" });
    expect(door).toHaveAttribute("aria-disabled", "true");
    expect(door).toHaveAttribute("title", REASON);
    fireEvent.click(door);
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(REASON);
  });

  it("the mobile tile is the same", () => {
    const onClick = vi.fn();
    render(<MobileGalleryPill count={3} newestUrl={null} unseen={0} onClick={onClick} disabledReason={REASON} />);
    const tile = screen.getByRole("button", { name: "Gallery — unavailable in private chats" });
    fireEvent.click(tile);
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(REASON);
  });
});
