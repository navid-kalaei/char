import { fireEvent, render, screen, within } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReactionBar, type ReactionBarProps } from "@/components/community/reaction-bar";
import { REACTION_EMOJI } from "@/lib/community/types";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";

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

// ── The character mount's empty hint (overlay audit F9) ─────────────────────
//
// A fresh character used to show only a dashed "+" that read as a leftover.
// The profile passes emptyHint="React"; it must go the moment any pill exists.

describe("ReactionBar emptyHint (character mount)", () => {
  it("no reactions: the hint sits beside the +", () => {
    stubPointer(false);
    render(<ReactionBar {...props} emptyHint="React" />);
    expect(screen.getByRole("button", { name: "Add a reaction" })).toBeInTheDocument();
    expect(screen.getByText("React")).toBeInTheDocument();
  });

  it("any counted reaction: no hint", () => {
    stubPointer(false);
    render(<ReactionBar {...props} counts={{ "♥": 1 }} emptyHint="React" />);
    expect(screen.getByRole("button", { name: /^like — 1 reactions/ })).toBeInTheDocument();
    expect(screen.queryByText("React")).toBeNull();
  });

  it("guest picks a glyph: inline sign-in prompt, count unchanged", () => {
    stubPointer(false);
    render(<ReactionBar {...props} signedIn={false} returnTo="/c/abc/name" emptyHint="React" />);
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "React with like" }));
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Sign in to react.");
    expect(within(status).getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login?next=%2Fc%2Fabc%2Fname",
    );
    // Nothing was optimistically counted for a guest.
    expect(screen.queryByRole("button", { name: /^like — / })).toBeNull();
  });
});

// ── Picker inside the Discover character overlay (audit RC2 / RC3) ──────────
//
// The overlay is a `useDialogChrome` modal; the picker opens INSIDE it. Escape
// used to reach both listeners and close the sheet with the picker; the touch
// sheet rendered under the overlay because both were bare z literals. The
// harness stands in for RouteModal (which needs a Next router) with the same
// hook, so this is the real nesting.

function Overlay({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useDialogChrome<HTMLDivElement>(true, onClose);
  return (
    <div role="dialog" aria-label="Character" ref={ref} tabIndex={-1}>
      {children}
    </div>
  );
}

describe("ReactionBar picker inside a modal overlay", () => {
  it("fine pointer: Escape closes the popover only, the overlay stays", () => {
    stubPointer(false);
    const closeOverlay = vi.fn();
    render(
      <Overlay onClose={closeOverlay}>
        <ReactionBar {...props} />
      </Overlay>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(closeOverlay).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(closeOverlay).toHaveBeenCalledTimes(1);
  });

  it("coarse pointer: the sheet is on the dialog layer and Escape closes it alone", () => {
    stubPointer(true);
    const closeOverlay = vi.fn();
    render(
      <Overlay onClose={closeOverlay}>
        <ReactionBar {...props} />
      </Overlay>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    const sheet = screen.getByRole("dialog", { name: "React" });
    // The ladder token, never a bare z literal — above the z-overlay route sheet.
    expect(sheet.className).toContain("z-dialog");
    expect(sheet.className).not.toMatch(/\bz-\d/);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "React" })).toBeNull();
    expect(closeOverlay).not.toHaveBeenCalled();
  });
});
