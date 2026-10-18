// The provenance row records the size that ARRIVED, not the size we asked for.
// Venice's `lustify-*` rows always return exactly 1.5× the requested dimensions
// (image-provider-options.md §3a), and `generated_image.params` is read back as
// the real dims of an owned image — both as provenance and as the reference
// dims a later img2img derives its size from — so a requested-dims row is a
// wrong row. Undecodable bytes must degrade to the request, never throw: the
// screen is what rejects garbage, not this.

import { describe, expect, it } from "vitest";
import sharp from "@/lib/images/sharp";
import { withDecodedDims } from "@/lib/images/deliver";
import type { GeneratedImageParams } from "@/lib/images/store";

const REQUESTED: GeneratedImageParams = {
  checkpoint: "lustify-v8",
  width: 832,
  height: 1216,
  steps: 30,
  guidance: 5,
  sampler: "dpmpp_2m",
  seed: 7,
};

const png = async (width: number, height: number): Promise<Uint8Array> =>
  new Uint8Array(await sharp({ create: { width, height, channels: 3, background: "#888" } }).png().toBuffer());

describe("withDecodedDims", () => {
  it("records the dimensions the provider actually returned (Venice lustify's 1.5×)", async () => {
    const got = await withDecodedDims(REQUESTED, await png(1248, 1824));
    expect(got).toEqual({ ...REQUESTED, width: 1248, height: 1824 });
  });

  it("leaves an honoured size alone", async () => {
    const got = await withDecodedDims(REQUESTED, await png(832, 1216));
    expect(got).toEqual(REQUESTED);
  });

  it("keeps the requested dims when the bytes cannot be decoded", async () => {
    const got = await withDecodedDims(REQUESTED, new Uint8Array([1, 2, 3]));
    expect(got).toEqual(REQUESTED);
  });
});
