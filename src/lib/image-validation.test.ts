// The shared upload re-encode (backlog #5): what reaches storage is OUR PNG of
// the uploaded pixels — never the uploaded bytes. Pure sharp; provenance mocked.
import { crc32 } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import sharp from "@/lib/images/sharp";

const owns = vi.fn<(userId: string, hash: string) => Promise<boolean>>(async () => false);
vi.mock("@/lib/images/provenance", () => ({
  ownsGeneratedHash: (userId: string, hash: string) => owns(userId, hash),
}));
// The CSAM screen has its own decision-table test (images/csam-screen.test.ts)
// and DB suite; here it is a pass-through so the re-encode is what's under test.
type ScreenInput = { userId: string; stored: Buffer; original: Buffer; ctx: UploadContext };
const screen = vi.fn<(input: ScreenInput) => Promise<{ ok: true } | { ok: false; status: 422 | 503; message: string }>>(
  async () => ({ ok: true }),
);
vi.mock("@/lib/images/csam-screen", () => ({
  screenUploadForCsam: (input: ScreenInput) => screen(input),
}));

const { uploadContext } = await import("@/lib/images/upload-context");
type UploadContext = import("@/lib/images/upload-context").UploadContext;
const { readValidatedImage, reencodeImage, ImageDecodeError, MAX_OUTPUT_EDGE } = await import(
  "@/lib/image-validation"
);

const CAP = 5 * 1024 * 1024;
const CTX = uploadContext(
  new Request("https://char.test/upload", { headers: { "x-forwarded-for": "203.0.113.7", "user-agent": "vitest" } }),
  "persona_avatar",
);
const file = (bytes: Uint8Array, type = "image/png") => new File([new Uint8Array(bytes)], "a.png", { type });
const png = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: "#4080c0" } }).png().toBuffer();

describe("readValidatedImage re-encodes every upload", () => {
  it("polyglot PNG: same pixels, appended payload gone, no original bytes survive", async () => {
    const payload = Buffer.from("<script>alert('polyglot')</script>");
    const upload = Buffer.concat([await png(6, 4), payload]);
    const out = await readValidatedImage(file(upload), CAP, "u1", CTX);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.bytes.includes(payload)).toBe(false);
    expect(out.bytes.equals(upload)).toBe(false);
    const meta = await sharp(out.bytes).metadata();
    // The re-encode writes the store's master format (WebP, MASTER_QUALITY).
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 6, 4]);
  });

  it("JPEG with EXIF: orientation applied, metadata dropped, WebP out", async () => {
    const upload = await sharp({ create: { width: 8, height: 4, channels: 3, background: "#c04080" } })
      .jpeg()
      .withMetadata({ orientation: 6 }) // 90° — a 8×4 reads back as 4×8 once applied
      .toBuffer();
    expect((await sharp(upload).metadata()).exif).toBeDefined();
    const out = await readValidatedImage(file(upload, "image/jpeg"), CAP, "u1", CTX);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const meta = await sharp(out.bytes).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 4, 8]);
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it("WebP in → a fresh WebP out (re-encoded, not passed through); oversized edge is capped", async () => {
    const upload = await sharp({ create: { width: MAX_OUTPUT_EDGE + 100, height: 10, channels: 3, background: "#000" } })
      .webp()
      .toBuffer();
    const out = await readValidatedImage(file(upload, "image/webp"), CAP, "u1", CTX);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const meta = await sharp(out.bytes).metadata();
    expect(meta.format).toBe("webp");
    expect(out.bytes.equals(upload)).toBe(false);
    expect(meta.width).toBe(MAX_OUTPUT_EDGE);
  });

  it("a PNG magic header on garbage is 415 (it used to pass)", async () => {
    const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("not pixels")]);
    const out = await readValidatedImage(file(fake), CAP, "u1", CTX);
    expect(out).toMatchObject({ ok: false, status: 415 });
  });

  it("the allowlist stays in front of sharp: GIF and SVG are 415 even though sharp decodes them", async () => {
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1");
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
    expect(await readValidatedImage(file(gif, "image/gif"), CAP, "u1", CTX)).toMatchObject({ ok: false, status: 415 });
    expect(await readValidatedImage(file(svg, "image/svg+xml"), CAP, "u1", CTX)).toMatchObject({ ok: false, status: 415 });
  });

  it("a decompression bomb (IHDR claims 7000×7000) is 413 before sharp allocates", async () => {
    const small = await png(1, 1);
    // Patch IHDR width/height (bytes 16–23) and recompute its CRC (bytes 29–32).
    const bomb = Buffer.from(small);
    bomb.writeUInt32BE(7000, 16);
    bomb.writeUInt32BE(7000, 20);
    bomb.writeUInt32BE(crc32(bomb.subarray(12, 29)), 29);
    const out = await readValidatedImage(file(bomb), CAP, "u1", CTX);
    expect(out).toMatchObject({ ok: false, status: 413 });
    await expect(reencodeImage(bomb)).rejects.toBeInstanceOf(ImageDecodeError);
  });

  it("over the byte cap is 413 before any decode", async () => {
    const out = await readValidatedImage(file(await png(2, 2)), 8, "u1", CTX);
    expect(out).toMatchObject({ ok: false, status: 413 });
  });

  it("EVERY result crosses the CSAM screen with the bytes that will be stored — the verbatim branch too", async () => {
    screen.mockClear();
    const upload = await png(5, 5);
    const out = await readValidatedImage(file(upload), CAP, "u1", CTX);
    const first = screen.mock.calls[0]?.[0];
    expect(out.ok && first?.stored.equals(out.bytes)).toBe(true);
    // The ORIGINAL rides along as evidence, and the door fills the file's name/type.
    expect(first?.original.equals(upload)).toBe(true);
    expect(first?.ctx).toMatchObject({ route: "persona_avatar", ip: "203.0.113.7", filename: "a.png", mime: "image/png" });
    owns.mockResolvedValueOnce(true);
    await readValidatedImage(file(upload), CAP, "u1", CTX);
    expect(screen).toHaveBeenCalledTimes(2);
    expect(screen.mock.calls[1]?.[0].stored.equals(upload)).toBe(true);
    // A refusal from the screen is the validator's refusal, untouched.
    screen.mockResolvedValueOnce({ ok: false, status: 422, message: "no" });
    expect(await readValidatedImage(file(upload), CAP, "u1", CTX)).toEqual({ ok: false, status: 422, message: "no" });
  });

  it("bytes this user generated on Char are stored VERBATIM (the §10.3 copy keeps its hash)", async () => {
    const generated = await png(3, 3);
    owns.mockResolvedValueOnce(true);
    const out = await readValidatedImage(file(generated), CAP, "owner", CTX);
    expect(out.ok && out.bytes.equals(generated)).toBe(true);
    expect(owns).toHaveBeenLastCalledWith("owner", expect.stringMatching(/^[a-f0-9]{64}$/));
  });
});
