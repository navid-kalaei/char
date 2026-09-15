import { describe, expect, it } from "vitest";
import { NO_DESCRIPTION, publicTagline } from "@/lib/characters/characters";

// Overlay audit L23: a character with no usable description must not show our
// placeholder as its hero tagline / meta description.
describe("publicTagline", () => {
  const c = (shortDescription: string, blurb = "") => ({ shortDescription, summary: { blurb } });

  it("hides the no-description placeholder", () => {
    expect(publicTagline(c(NO_DESCRIPTION))).toBe("");
  });

  it("keeps a real tagline, falling back to the blurb", () => {
    expect(publicTagline(c("A wry mechanic."))).toBe("A wry mechanic.");
    expect(publicTagline(c("", "Blurb."))).toBe("Blurb.");
  });
});
