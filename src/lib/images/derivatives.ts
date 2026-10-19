import sharp from "@/lib/images/sharp";
import { putBlob, TILE_CONTENT_TYPE, tileKey, VIEW_CONTENT_TYPE, viewKey } from "@/lib/images/blobs";
import { reportError } from "@/lib/report-error";

/**
 * The WebP derivatives of a generated image, written once at delivery beside
 * the untouched PNG master (image-derivatives-webp-2026-10-18.md §3.1):
 *
 *  - tile (`tileKey`, 400 px wide, ~40 KB) — what every tile-sized consumer
 *    (My images grid, picker grids, the /i masonry) fetches via `?tile=1`;
 *  - view (`viewKey`, 1200 px long edge, ~300 KB) — what open views (the
 *    lightbox, /i, the private viewer, the chat gallery, the studio canvas)
 *    fetch via `?view=1` instead of the ~6 MB master.
 *
 * `/img/[hash]` serves both through the SAME authorization branches as the PNG
 * and falls back to the PNG when a derivative is missing — every image delivered
 * before a derivative existed has none, and nothing here ever re-encodes or
 * re-keys a master: the identity of an image stays sha256(master bytes).
 *
 * Best-effort by design: a failed encode is reported and the image still
 * delivers — a derivative is a page-weight optimisation, never a delivery gate.
 */

/** 400 px wide: a My-images column is ≤ ~300 css px, the /i masonry ≤ ~360;
 *  400 covers 1× everywhere and 2× DPR on phones. */
export const TILE_WIDTH = 400;
const TILE_QUALITY = 78;

export async function encodeTile(bytes: Uint8Array): Promise<Uint8Array> {
  const out = await sharp(bytes).resize({ width: TILE_WIDTH, withoutEnlargement: true }).webp({ quality: TILE_QUALITY }).toBuffer();
  return new Uint8Array(out);
}

/** Encode + store the tile for `hash`. Never throws (see module note). */
export async function putTile(hash: string, bytes: Uint8Array): Promise<void> {
  try {
    await putBlob(tileKey(hash), await encodeTile(bytes), TILE_CONTENT_TYPE);
  } catch (err) {
    reportError("images.tile", err, { hash });
  }
}

/** 1200 px on the LONG edge: a viewport shows at most ~1200 px of an open
 *  view, portrait or landscape. `fit: "inside"` bounds both edges so a 1248×1824
 *  portrait and a 1600×900 landscape both land at 1200 on their long side;
 *  `withoutEnlargement` leaves a smaller master at its own size. */
export const VIEW_LONG_EDGE = 1200;
export const VIEW_QUALITY = 85;

export async function encodeView(bytes: Uint8Array): Promise<Uint8Array> {
  const out = await sharp(bytes)
    .resize({ width: VIEW_LONG_EDGE, height: VIEW_LONG_EDGE, fit: "inside", withoutEnlargement: true })
    .webp({ quality: VIEW_QUALITY })
    .toBuffer();
  return new Uint8Array(out);
}

/** Encode + store the view for `hash`. Never throws (see module note). */
export async function putView(hash: string, bytes: Uint8Array): Promise<void> {
  try {
    await putBlob(viewKey(hash), await encodeView(bytes), VIEW_CONTENT_TYPE);
  } catch (err) {
    reportError("images.view", err, { hash });
  }
}
