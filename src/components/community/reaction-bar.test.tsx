import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReactionBar, type ReactionBarProps } from "@/components/community/reaction-bar";
import { REACTION_EMOJI } from "@/lib/community/types";

// ── Coarse-pointer picker (closes step 1's "unverifiable headlessly" item) ───
//
// The reaction picker is the one place the design asks for a *behavioural*
// difference by pointer type: an anchored popover on a hover-capable pointer,
// the doc's bottom SHEET with ≥44px targets on touch. `/browse`'s headless
// Chromium cannot be put into `(pointer: coarse)` — the CDP touch-emulation
// method is not on its allowlist — so the touch branch had never rendered
// anywhere. It is a `useCoarsePointer()` (matchMedia) branch, not a CSS
// variant, which makes it exactly the kind of thing jsdom CAN prove: stub the
// media query, render, and assert which surface comes up.
//
// The other half of the step-1/2 list needs no stub: AppNav's More-sheet rows
// are `min-h-11` unconditionally, not pointer-gated, and were measured at 44px
// in the browser.

function stubPointer(coarse: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string): MediaQueryList => ({
      matches: query.includes("pointer: coarse") ? coarse : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const props: ReactionBarProps = {
  targetKind: "character",
  targetId: "abc",
  counts: {},
  mine: [],
  signedIn: true,
};

describe("ReactionBar picker by pointer type", () => {
  it("coarse pointer: bottom sheet, every glyph a 44px target", () => {
    stubPointer(true);
    render(<ReactionBar {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));

    const sheet = screen.getByRole("dialog", { name: "React" });
    // No popover — the two surfaces are mutually exclusive.
    expect(screen.queryByRole("menu")).toBeNull();

    const glyphs = within(sheet).getAllByRole("button");
    expect(glyphs).toHaveLength(REACTION_EMOJI.length);
    for (const g of glyphs) {
      // `size-11` = 44px. Asserted as the class because jsdom has no layout;
      // the token → pixel mapping is Tailwind's, not ours.
      expect(g.className).toContain("size-11");
    }
  });

  it("fine pointer: anchored popover, no sheet", () => {
    stubPointer(false);
    render(<ReactionBar {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));

    expect(screen.queryByRole("dialog", { name: "React" })).toBeNull();
    const menu = screen.getByRole("menu");
    const glyphs = within(menu).getAllByRole("menuitem");
    expect(glyphs).toHaveLength(REACTION_EMOJI.length);
    for (const g of glyphs) expect(g.className).toContain("h-8 w-8");
  });
});
