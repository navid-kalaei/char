import sharp from "@/lib/images/sharp";
import { putBlob, TILE_CONTENT_TYPE, tileKey } from "@/lib/images/blobs";
import { reportError } from "@/lib/report-error";

/**
 * Tile derivative of a generated image — the ~40 KB WebP every tile-sized
 * consumer (My images grid, picker grids, the /i masonry) fetches instead of
 * the ~1.3 MB PNG. Written once at delivery beside the PNG under
 * `tileKey(hash)`; served by `/img/[hash]?tile=1` through the SAME
 * authorization branches as the PNG, falling back to the PNG when the tile is
 * missing (every image delivered before this existed).
 *
 * Best-effort by design: a failed encode is reported and the image still
 * delivers — a tile is a page-weight optimisation, never a delivery gate.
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
