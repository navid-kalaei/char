// The view derivative: a 1200 px-long-edge WebP written beside the PNG master
// (image-derivatives-webp-2026-10-18.md §3.1, §6). The encoder must bound the
// LONG edge (portrait and landscape alike), never enlarge, and always come out
// smaller than the PNG it derives from; the key builders must refuse anything
// that is not `<sha256>.view`, because the key regex is also what keeps the dev
// fallback's path join inside data/blobs.

import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import sharp from "@/lib/images/sharp";
import {
  AVATAR_PEEK_WIDTH,
  AVATAR_SIZES,
  AVATAR_TILE_WIDTH,
  AVATAR_VIEW_WIDTH,
  AvatarSizeSchema,
  avatarKey,
  blobSize,
  imageObjectKeys,
  parseAvatarSize,
  tileKey,
  viewKey,
} from "@/lib/images/blobs";
import {
  AVATAR_DERIVATIVE_QUALITY,
  encodeAvatarDerivative,
  encodeMaster,
  encodeView,
  MASTER_QUALITY,
  VIEW_LONG_EDGE,
} from "@/lib/images/derivatives";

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

describe("encodeAvatarDerivative", () => {
  it("1248×1824 (the default render) → WebP exactly 160 / 400 / 1200 wide, aspect kept, smaller than the PNG", async () => {
    const input = await noisyPng(1248, 1824);
    for (const width of AVATAR_SIZES) {
      const out = await encodeAvatarDerivative(input, width);
      expect(WEBP_MAGIC(out)).toBe(true);
      expect(await dims(out)).toEqual({ width, height: Math.round((1824 * width) / 1248) });
      expect(out.length).toBeLessThan(input.length);
    }
  });

  it("a 100-wide source stays 100 wide at every size (withoutEnlargement)", async () => {
    const input = await noisyPng(100, 140);
    for (const width of AVATAR_SIZES) {
      expect(await dims(await encodeAvatarDerivative(input, width))).toEqual({ width: 100, height: 140 });
    }
  });

  it("quality sits in the tile's band, never below q78 (pitfall 4: a JPEG upload's second lossy hop)", () => {
    expect(AVATAR_DERIVATIVE_QUALITY).toBeGreaterThanOrEqual(78);
    expect(AVATAR_DERIVATIVE_QUALITY).toBeLessThanOrEqual(85);
  });
});

describe("avatar sizes — ONE closed set drives the key builder, the ?s= parser and the store", () => {
  it("AVATAR_SIZES is exactly the three named widths (peek, tile, view)", () => {
    expect(AVATAR_SIZES).toEqual([AVATAR_PEEK_WIDTH, AVATAR_TILE_WIDTH, AVATAR_VIEW_WIDTH]);
    expect(AVATAR_SIZES).toEqual([160, 400, 1200]);
  });

  it("every size produces `<hash>.avatar<size>`, which the store accepts; no size = the master", async () => {
    expect(avatarKey(H)).toBe(`${H}.avatar`);
    for (const size of AVATAR_SIZES) {
      expect(avatarKey(H, size)).toBe(`${H}.avatar${size}`);
      await expect(blobSize(avatarKey(H, size))).resolves.toBeNull(); // accepted (absent), not thrown
      expect(AvatarSizeSchema.safeParse(String(size)).success).toBe(true);
      expect(parseAvatarSize(String(size))).toBe(size);
    }
    expect(() => avatarKey("not-a-hash", 160)).toThrow();
  });

  it("anything outside the set is 'no size' (= master), never an error", () => {
    for (const bad of ["999", "abc", "", "160px", "1600", null, undefined]) {
      expect(parseAvatarSize(bad)).toBeUndefined();
    }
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

describe("encodeMaster", () => {
  it("is a full-size WebP at MASTER_QUALITY: same dimensions, no resize, no metadata, far smaller than the PNG", async () => {
    const input = await noisyPng(1248, 1824);
    const out = await encodeMaster(input);
    expect(WEBP_MAGIC(out)).toBe(true);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([1248, 1824]);
    expect(meta.exif).toBeUndefined();
    expect(out.length).toBeLessThan(input.length);
    // The pinned quality: a drift here changes every new master on the platform.
    expect(MASTER_QUALITY).toBe(95);
  });

  it("re-encoding a WebP master is a no-op in shape (a WebP in stays full-size WebP)", async () => {
    const once = await encodeMaster(await noisyPng(640, 480));
    const twice = await encodeMaster(once);
    expect(WEBP_MAGIC(twice)).toBe(true);
    const meta = await sharp(twice).metadata();
    expect([meta.width, meta.height]).toEqual([640, 480]);
  });
});
