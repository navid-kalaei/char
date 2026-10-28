// `imageMimeOf` is what every in-memory image site labels its bytes with (the
// screens, OG data URIs, the fal img2img URI, persona avatar routes). It must
// name the three accepted formats by their magic bytes and nothing else — a
// WebP mislabelled PNG is exactly the bug this replaces.
import { describe, expect, it } from "vitest";
import sharp from "@/lib/images/sharp";
import { imageMimeOf } from "@/lib/images/mime";

const px = () => sharp({ create: { width: 2, height: 2, channels: 3, background: "#123456" } });

describe("imageMimeOf", () => {
  it("names PNG, JPEG and WebP by magic bytes", async () => {
    expect(imageMimeOf(new Uint8Array(await px().png().toBuffer()))).toBe("image/png");
    expect(imageMimeOf(new Uint8Array(await px().jpeg().toBuffer()))).toBe("image/jpeg");
    expect(imageMimeOf(new Uint8Array(await px().webp().toBuffer()))).toBe("image/webp");
  });

  it("is null for anything else — junk, empty, GIF, SVG, a RIFF that is not WEBP", () => {
    expect(imageMimeOf(new Uint8Array())).toBeNull();
    expect(imageMimeOf(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))).toBeNull();
    expect(imageMimeOf(new TextEncoder().encode("GIF89a........"))).toBeNull();
    expect(imageMimeOf(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(imageMimeOf(new TextEncoder().encode("RIFF....WAVEfmt "))).toBeNull();
  });
});
