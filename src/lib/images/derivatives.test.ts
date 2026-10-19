// The view derivative: a 1200 px-long-edge WebP written beside the PNG master
// (image-derivatives-webp-2026-10-18.md §3.1, §6). The encoder must bound the
// LONG edge (portrait and landscape alike), never enlarge, and always come out
// smaller than the PNG it derives from; the key builders must refuse anything
// that is not `<sha256>.view`, because the key regex is also what keeps the dev
// fallback's path join inside data/blobs.

import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import sharp from "@/lib/images/sharp";
import { blobSize, imageObjectKeys, tileKey, viewKey } from "@/lib/images/blobs";
import { encodeView, VIEW_LONG_EDGE } from "@/lib/images/derivatives";

/** A PNG of incompressible noise, so the PNG is as large as a real render's
 *  (~6 MB at 1248×1824) and the "smaller than the input" assertion means
 *  something — a flat colour would make it vacuous. */
const noisyPng = async (width: number, height: number): Promise<Uint8Array> =>
  new Uint8Array(await sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).png().toBuffer());

const WEBP_MAGIC = (bytes: Uint8Array) =>
  Buffer.from(bytes.subarray(0, 4)).toString("ascii") === "RIFF" &&
  Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "WEBP";

const dims = async (bytes: Uint8Array) => {
  const { width, height } = await sharp(bytes).metadata();
  return { width, height };
};

const H = "a".repeat(64);

describe("encodeView", () => {
  it("1248×1824 (the default model's 1.5× portrait) → WebP, long edge exactly 1200, smaller than the PNG", async () => {
    const input = await noisyPng(1248, 1824);
    const out = await encodeView(input);
    expect(WEBP_MAGIC(out)).toBe(true);
    const d = await dims(out);
    expect(d.height).toBe(VIEW_LONG_EDGE);
    expect(d.width).toBeLessThanOrEqual(VIEW_LONG_EDGE);
    expect(d.width).toBe(Math.round((1248 * 1200) / 1824));
    expect(out.length).toBeLessThan(input.length);
  });

  it("832×1216 → the long edge is capped at 1200 and the short edge is NOT enlarged past its ratio", async () => {
    const d = await dims(await encodeView(await noisyPng(832, 1216)));
    expect(d.height).toBe(1200);
    expect(d.width).toBe(Math.round((832 * 1200) / 1216));
    expect(d.width).toBeLessThan(832);
  });

  it("1024×1024 stays 1024 (withoutEnlargement)", async () => {
    const d = await dims(await encodeView(await noisyPng(1024, 1024)));
    expect(d).toEqual({ width: 1024, height: 1024 });
  });

  it("1600×900 landscape → 1200×675 (fit: inside bounds the WIDTH when that is the long edge)", async () => {
    const d = await dims(await encodeView(await noisyPng(1600, 900)));
    expect(d).toEqual({ width: 1200, height: 675 });
  });
});

describe("view keys", () => {
  it("viewKey is <hash>.view and refuses a non-hash", () => {
    expect(viewKey(H)).toBe(`${H}.view`);
    expect(() => viewKey("not-a-hash")).toThrow();
  });

  it("imageObjectKeys is exactly PNG + tile + view, never an avatar key", () => {
    expect(imageObjectKeys(H)).toEqual([H, tileKey(H), viewKey(H)]);
    expect(imageObjectKeys(H).some((k) => k.includes(".avatar"))).toBe(false);
  });

  // BLOB_KEY_RE is module-private; blobSize validates every key through it
  // before touching the store, so a rejection surfaces as a throw and an
  // accepted (absent) key as null.
  it("the store accepts `.view` and rejects `.view1`, `.tile160`, `.viewx`", async () => {
    await expect(blobSize(`${H}.view`)).resolves.toBeNull();
    for (const bad of [`${H}.view1`, `${H}.tile160`, `${H}.viewx`]) {
      await expect(blobSize(bad)).rejects.toThrow(/Invalid blob hash/);
    }
  });
});
