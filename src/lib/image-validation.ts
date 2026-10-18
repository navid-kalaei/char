// Shared upload-image validation + re-encode. Used by every multipart image
// upload route (persona avatar, character create/edit, cast-member card) so the
// allowlist and the hygiene can't drift. The card-import sanitizer shares the
// re-encode half.
//
// Client-declared MIME types are attacker-controlled, so the real magic bytes are
// checked — and a magic-byte check alone is NOT enough to store bytes we then
// serve from our own origin: a polyglot (valid PNG header + appended HTML/ZIP/
// script) passes it, and EXIF/GPS metadata rides along into storage. So the
// upload is fully DECODED and RE-ENCODED with sharp: the stored PNG is written by
// us from raw pixels — original chunks, trailing data, ICC/EXIF and any appended
// payload are all discarded (backlog #5 / roadmap image-storage §P1).
//
// The ONE exception is bytes this user already generated on Char (§10.3): the
// creator applies a generated image by COPYING its bytes through the same
// multipart field, and the publish gates prove provenance by sha256 membership
// (`ownsGeneratedHash`). Re-encoding those would change the hash and lock every
// creator-made portrait out of publishing, so they are stored verbatim — they
// are provider output we already screened, not user-controlled bytes.
//
// AFTER the re-encode (or the verbatim branch), every result crosses the CSAM
// hash screen (`images/csam-screen.ts`, L19): a match is quarantined and the
// upload refused with a generic 422; a provider outage or a misconfigured
// gate refuses it with a 503 — never silently allowed. The screen is inside
// THIS function so a route cannot store a File without it.

import { createHash } from "node:crypto";
import sharp from "@/lib/images/sharp";
import { screenUploadForCsam } from "@/lib/images/csam-screen";
import type { UploadContext } from "@/lib/images/upload-context";
import { ownsGeneratedHash } from "@/lib/images/provenance";

// Magic-byte allowlist: PNG / JPEG / WebP (the set the avatar forms accept).
// Kept in FRONT of sharp on purpose — sharp would also decode GIF/TIFF/AVIF/SVG,
// and an SVG upload must never reach it.
export function looksLikeImage(b: Uint8Array): boolean {
  if (
    b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 // PNG \x89PNG
  )
    return true;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true; // JPEG
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 // WEBP
  )
    return true;
  return false;
}

/** Decoded pixel cap — rejects decompression bombs before sharp allocates. */
export const MAX_INPUT_PIXELS = 36_000_000; // ~6000x6000
/** Longest output edge; cards are typically 400x600, keep generous headroom. */
export const MAX_OUTPUT_EDGE = 2048;

/** sharp refused the bytes: 413 for the pixel bomb, 415 for anything undecodable. */
export class ImageDecodeError extends Error {
  readonly status: 413 | 415;
  constructor(status: 413 | 415, message: string) {
    super(message);
    this.name = "ImageDecodeError";
    this.status = status;
  }
}

/**
 * Decode + re-encode so no original bytes survive: single frame, EXIF
 * orientation applied THEN all metadata dropped, longest edge capped, PNG out.
 * Pure (no DB) — the unit-testable half.
 */
export async function reencodeImage(bytes: Uint8Array): Promise<Buffer> {
  try {
    return await sharp(bytes, {
      limitInputPixels: MAX_INPUT_PIXELS,
      // Single frame only — APNG/animated-WebP frames are dropped with the rest.
      pages: 1,
    })
      // Apply the EXIF orientation so the pixels come out upright; the EXIF
      // itself is dropped (no `.withMetadata()`).
      .rotate()
      .resize({
        width: MAX_OUTPUT_EDGE,
        height: MAX_OUTPUT_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9 })
      .toBuffer();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (/pixel limit/i.test(msg)) {
      throw new ImageDecodeError(413, "Image dimensions are too large");
    }
    throw new ImageDecodeError(415, "Image could not be decoded — it may be corrupt");
  }
}

export type ImageValidation =
  | { ok: true; bytes: Buffer }
  | { ok: false; status: 413 | 415 | 422 | 503; message: string };

/**
 * Read an uploaded image File into CLEAN bytes: the size cap (413), the
 * magic-byte allowlist (415), a full sharp re-encode (413/415 on refusal), then
 * the CSAM hash screen (422 on a match, 503 when it cannot run — see the
 * header). `userId` is the verified session's — bytes whose sha256 are one of
 * THIS user's generated images skip the re-encode and are returned verbatim
 * (see the header) but are screened all the same. Callers handle
 * field-presence / emptiness (which differ per route) and store `bytes`, never
 * the original File.
 */
export async function readValidatedImage(
  file: File,
  maxBytes: number,
  userId: string,
  /** The request this upload rode in on (`uploadContext(req, door)`) — recorded
   *  only if the CSAM screen matches. Required, so no door can skip it. */
  ctx: UploadContext,
): Promise<ImageValidation> {
  if (file.size > maxBytes) {
    return {
      ok: false,
      status: 413,
      message: `Avatar exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`,
    };
  }
  const raw = Buffer.from(await file.arrayBuffer());
  if (!looksLikeImage(raw)) {
    return { ok: false, status: 415, message: "Avatar must be a PNG, JPEG, or WebP image" };
  }
  const hash = createHash("sha256").update(raw).digest("hex");
  let bytes: Buffer;
  if (await ownsGeneratedHash(userId, hash)) {
    bytes = raw;
  } else {
    try {
      bytes = await reencodeImage(raw);
    } catch (err) {
      if (err instanceof ImageDecodeError) {
        return { ok: false, status: err.status, message: err.message };
      }
      throw err;
    }
  }
  const screen = await screenUploadForCsam({
    userId,
    stored: bytes,
    original: raw,
    ctx: { ...ctx, filename: file.name || null, mime: file.type || null },
  });
  if (!screen.ok) return screen;
  return { ok: true, bytes };
}
