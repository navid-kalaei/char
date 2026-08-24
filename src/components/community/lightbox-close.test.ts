import { describe, expect, it } from "vitest";
import { isColdVisit } from "@/components/community/lightbox-close";

// ✕ / Esc / swipe-down: back() when the viewer was reached client-side, else
// push(closeHref). Paging REPLACES within the viewer's namespace, so a cold
// load that has paged is still cold — the old whole-URL comparison got exactly
// that case wrong once paging moved from `?img=` to the path.
describe("isColdVisit — where ✕ lands", () => {
  it("a direct load onto an image is cold, paged or not", () => {
    expect(isColdVisit("/i/abc", "/i/abc")).toBe(true);
    expect(isColdVisit("/i/abc", "/i/def")).toBe(true); // ‹ › replaced the path
    expect(isColdVisit("/images/abc", "/images/def")).toBe(true);
  });

  it("opening an image from its index is warm (the index has no trailing slash)", () => {
    expect(isColdVisit("/i", "/i/abc")).toBe(false);
    expect(isColdVisit("/images", "/images/abc")).toBe(false);
  });

  it("opening an image from any other page is warm", () => {
    expect(isColdVisit("/", "/i/abc")).toBe(false);
    expect(isColdVisit("/t/scifi", "/i/abc")).toBe(false);
    expect(isColdVisit("/u/mika", "/i/abc")).toBe(false);
    expect(isColdVisit("/c/xyz/some-name", "/i/abc")).toBe(false);
  });

  it("the public page opened from the private viewer goes BACK to it", () => {
    expect(isColdVisit("/images/abc", "/i/pub")).toBe(false);
    // …and the private viewer reached from a cold public page is warm too.
    expect(isColdVisit("/i/pub", "/images/abc")).toBe(false);
  });
});
