import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dialogLayerCount } from "@/lib/hooks/dialog-stack";
import CharacterOverlayLoading from "./loading";

// ── The overlay's loading frame (discover-character-overlay-audit F14) ───────
//
// The frame is the real RouteModal, so the backdrop/panel show on the tap and
// Escape closes the sheet while the route is still rendering.

const nav = vi.hoisted(() => ({ pathname: "/c/abc/astrid", back: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => nav,
}));
// Only a class string is imported from the profile; its DB graph stays out of jsdom.
vi.mock("@/app/(public)/c/[id]/[[...slug]]/character-profile", () => ({ ART_BACK_CLASS: "" }));

afterEach(cleanup);

describe("@modal (.)c loading.tsx", () => {
  it("renders the RouteModal frame labelled 'Loading character'", () => {
    render(<CharacterOverlayLoading />);
    const dialog = screen.getByRole("dialog", { name: "Loading character" });
    expect(dialog).toHaveAttribute("data-route-modal");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Start chat →" })).toBeDisabled();
    expect(dialogLayerCount()).toBe(1);
  });

  it("Escape closes the sheet while it loads", () => {
    render(<CharacterOverlayLoading />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(nav.back).toHaveBeenCalledTimes(1);
  });
});
