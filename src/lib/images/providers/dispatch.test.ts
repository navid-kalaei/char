// The CHAR_FAKE_IMAGE seam renders REAL shapes (visual-regression.md §4.2): a
// 1×1 fake stretched into every box, so aspect-ratio bugs were invisible under
// every fake-image suite and the visual crawl. Pins the shape, the per-call
// unique hash, the prompt-derived colour, and that the markers + knobs survive.

import { createHash } from "crypto";
import sharp from "@/lib/images/sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withDecodedDims } from "@/lib/images/deliver";
import type { ImageBackend } from "@/lib/images/image-catalog";
import type { ImageRenderRequest } from "@/lib/images/providers/contract";
import { dispatchRender, fakeImagePng, FAKE_IMAGE_FAIL_MARKER } from "@/lib/images/providers/dispatch";

const BACKEND = { provider: "novita" } as unknown as ImageBackend;
const req = (width: number, height: number, prompt = "a lighthouse"): ImageRenderRequest => ({
  checkpoint: "fake",
  prompt,
  negative: "",
  width,
  height,
  steps: 1,
  guidance: 1,
  sampler: "fake",
  seed: 1,
});
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("CHAR_FAKE_IMAGE renders real shapes", () => {
  beforeEach(() => {
    process.env.CHAR_FAKE_IMAGE = "1";
  });
  afterEach(() => {
    delete process.env.CHAR_FAKE_IMAGE;
    delete process.env.CHAR_FAKE_IMAGE_BYTES;
  });

  it("decodes at the requested width×height, and params record it", async () => {
    const bytes = await dispatchRender(BACKEND, "", req(1216, 832));
    const meta = await sharp(Buffer.from(bytes)).metadata();
    expect([meta.width, meta.height]).toEqual([1216, 832]);
    const params = await withDecodedDims(
      { checkpoint: "fake", width: 1, height: 1, steps: 1, guidance: 1, sampler: "fake", seed: 1 },
      bytes,
    );
    expect([params.width, params.height]).toEqual([1216, 832]);
  });

  it("gives every call a distinct hash (R2 keys never alias)", async () => {
    const a = await dispatchRender(BACKEND, "", req(64, 96));
    const b = await dispatchRender(BACKEND, "", req(64, 96));
    expect(sha(a)).not.toBe(sha(b));
  });

  it("derives the colour from the prompt, deterministically", async () => {
    const px = async (prompt: string) => (await sharp(await fakeImagePng(4, 4, prompt)).raw().toBuffer()).subarray(0, 3);
    expect(await px("same")).toEqual(await px("same"));
    expect(await px("one")).not.toEqual(await px("another"));
    expect(sha(await fakeImagePng(8, 8, "k"))).toBe(sha(await fakeImagePng(8, 8, "k")));
  });

  it("keeps the FAIL marker and the BYTES knob", async () => {
    await expect(dispatchRender(BACKEND, "", req(8, 8, `x ${FAKE_IMAGE_FAIL_MARKER}`))).rejects.toThrow(/FAKE_IMAGE_FAIL/);
    process.env.CHAR_FAKE_IMAGE_BYTES = "50000";
    const padded = await dispatchRender(BACKEND, "", req(8, 8));
    expect(padded.length).toBe(50_000);
    expect((await sharp(Buffer.from(padded)).metadata()).width).toBe(8);
  });
});
