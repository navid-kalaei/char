// The /i ⋯ menu's Download: the PNG master under a human filename
// (requirement §3.4) — never a derivative, never the bare 64-char hash.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LightboxMenu } from "@/components/community/lightbox-menu";
import { imageDownloadName } from "@/lib/images/urls";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/i/abc",
}));

const HASH = "c".repeat(64);

describe("LightboxMenu Download", () => {
  it("links the master with imageDownloadName's filename", () => {
    render(
      <LightboxMenu
        imageUrl={`/img/${HASH}`}
        downloadName={imageDownloadName("Kayla Brandt", HASH)}
        publicId="abc"
        hidden={false}
        isPublisher={false}
        isCharacterCreator={false}
        signedIn={false}
        returnTo="/i/abc"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /more options/i }));
    const download = screen.getByRole("menuitem", { name: /download/i });
    expect(download).toHaveAttribute("href", `/img/${HASH}`);
    expect(download).toHaveAttribute("download", "kayla-brandt-cccccccc.webp");
  });
});
