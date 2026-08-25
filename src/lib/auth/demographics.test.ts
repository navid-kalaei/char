import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { GENDER_OPTIONS, genderThemeClass } from "@/lib/auth/demographics";

// ── Gender theming is PARKED ────────────────────────────────────────────────
//
// The product decision: every user gets the house theme regardless of gender.
// The MECHANISM stays (the map in demographics.ts, the .theme-* blocks in
// globals.css, the admin switcher) so it can be revived with one flag — which
// only works if nobody garbage-collects the parked half in the meantime.
//
// So this guards BOTH directions: off today, and still revivable tomorrow.

const THEME_CLASSES = ["theme-rose", "theme-amethyst", "theme-teal"];

describe("gender theming is parked", () => {
  it("no gender resolves to an accent class", () => {
    for (const { value } of GENDER_OPTIONS) {
      expect(genderThemeClass(value), `gender "${value}" must get the house theme`).toBe("");
    }
    // Unknown / missing values too — the whole function returns "" today.
    expect(genderThemeClass(null)).toBe("");
    expect(genderThemeClass(undefined)).toBe("");
    expect(genderThemeClass("something-new")).toBe("");
  });

  it("the parked accent tokens still exist in globals.css", () => {
    const css = readFileSync(join(__dirname, "../../app/globals.css"), "utf8");
    for (const cls of THEME_CLASSES) {
      expect(css, `.${cls} was removed — reactivating gender theming would revive dead CSS`)
        .toContain(`.${cls} {`);
    }
  });

  it("the parked mapping still exists in this module's source", () => {
    const src = readFileSync(join(__dirname, "demographics.ts"), "utf8");
    for (const cls of THEME_CLASSES) {
      expect(src, `the "${cls}" branch was removed — the mapping is the thing being preserved`)
        .toContain(`"${cls}"`);
    }
  });

  it("the theme-shell still knows every parked accent", () => {
    // The admin picker is hidden behind the same flag, but its THEME_OPTIONS
    // list is what re-applies these classes on revival — and it is also what
    // ALL_THEME_CLASSES (the <html> cleanup list) is derived from, so a class
    // dropped here would leak onto <html> forever if theming came back.
    const shell = readFileSync(join(__dirname, "../../components/app-theme-shell.tsx"), "utf8");
    for (const cls of THEME_CLASSES) {
      expect(shell, `app-theme-shell.tsx dropped "${cls}" from THEME_OPTIONS`)
        .toContain(`"${cls}"`);
    }
  });

  it("one flag governs both the mapping and the admin picker", () => {
    // The point of the export: reactivation is ONE flip, not a hunt for a
    // second switch that hides the preview UI.
    const shell = readFileSync(join(__dirname, "../../components/app-theme-shell.tsx"), "utf8");
    expect(shell, "the picker must be gated on the shared GENDER_THEMING_ENABLED flag")
      .toContain("GENDER_THEMING_ENABLED && isAdmin");
  });
});
