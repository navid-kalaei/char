import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// ── Drift guard: AppNav's mobile tab bar vs AppFooter's clearance (rule 3) ───
//
// Two literals in two files that MUST agree. `AppNav` renders a `fixed
// inset-x-0 bottom-0` tab bar on mobile; `AppFooter` reserves space under the
// last line with a `max-lg:pb-[calc(N px + env(safe-area-inset-bottom))]`
// arbitrary value (N = the measured px below). NOTE: keep that placeholder
// spaced out like this in prose — Tailwind's content scanner reads even
// comments, and a contiguous `pb-[calc(<N>px+...)]` is invalid CSS once
// compiled, which 500s every page on a fresh build (see the `@source not
// "**/*.md"` note atop globals.css for the same class of incident). If the
// bar ever grows past N, the legal micro-footer (18+ · Terms · helpline · ©)
// renders BEHIND it and cannot be read or tapped — and nothing else in the
// build fails.
//
// Why a source-text guard and not a derivation: the footer's clearance is a
// Tailwind arbitrary value, which is resolved by scanning source literals, so
// it cannot read a JS constant; and the bar's height is content-derived (its
// row box + its two paddings), which jsdom cannot lay out. So the two sides are
// pinned to ONE measured number here, and any edit to either side goes red
// until someone re-measures the bar in a browser and updates both.
//
// Measured 67.75px in Chromium at 390x844 (step 2 browser pass): 2px top pad
// (`pt-0.5`) + a 43.75px row (`h-5` icon + `gap-[3px]` + a 10.5px label line,
// floored by `min-h-11`, with `pt-2`/`pb-1`) + 14px bottom pad. Rounded UP.
const TAB_BAR_PX = 68;

const COMPONENTS = __dirname;
const read = (file: string): string => readFileSync(join(COMPONENTS, file), "utf8");

const NAV = read("app-nav.tsx");
const FOOTER = read("app-footer.tsx");

/** Every `max-lg` clearance literal in AppFooter, as numbers. */
function footerClearances(source: string): number[] {
  return [...source.matchAll(/max-lg:pb-\[calc\((\d+)px\+env\(safe-area-inset-bottom\)\)\]/g)].map(
    (m) => Number(m[1])
  );
}

describe("mobile tab bar ↔ footer clearance", () => {
  // The bar's vertical box comes from exactly these literals. Pinning them is
  // what makes an edit to the BAR side fail: change any of them and the 68px
  // above is stale, so re-measure at 390x844 and update TAB_BAR_PX + the footer.
  it("the tab bar still has the padding/row box TAB_BAR_PX was measured from", () => {
    expect(NAV).toContain(`style={{ paddingBottom: "max(14px, env(safe-area-inset-bottom))" }}`);
    expect(NAV).toContain(
      `className="fixed inset-x-0 bottom-0 z-40 flex border-t border-sidebar-border bg-sidebar px-1.5 pt-0.5 lg:hidden"`
    );
    expect(NAV).toContain(
      '"flex min-h-11 flex-1 flex-col items-center justify-center gap-[3px] pb-1 pt-2 text-[10.5px] font-medium transition-colors"'
    );
  });

  it("every footer branch reserves at least the bar's height", () => {
    const clearances = footerClearances(FOOTER);
    // Non-vacuity: a rename of the class shape must not silently pass.
    expect(clearances.length).toBeGreaterThan(0);
    for (const px of clearances) {
      expect(
        px,
        `footer clearance ${px}px < tab bar ${TAB_BAR_PX}px — the legal micro-footer would sit behind the bar`
      ).toBeGreaterThanOrEqual(TAB_BAR_PX);
    }
  });

  it("no <footer> ships without the clearance", () => {
    // A new branch (a third footer variant) that forgets the padding is the
    // other way the micro-footer disappears behind the bar.
    const footers = FOOTER.match(/<footer\b/g)?.length ?? 0;
    expect(footers).toBeGreaterThan(0);
    expect(footerClearances(FOOTER)).toHaveLength(footers);
  });
});
