import sharp from "@/lib/images/sharp";
import {
  AVATAR_DERIVATIVE_CONTENT_TYPE,
  AVATAR_SIZES,
  avatarKey,
  putBlob,
  TILE_CONTENT_TYPE,
  tileKey,
  VIEW_CONTENT_TYPE,
  viewKey,
  type AvatarSize,
} from "@/lib/images/blobs";
import { reportError } from "@/lib/report-error";

/**
 * The master encoder plus the WebP derivatives of a generated image, written
 * once at delivery beside the master (image-derivatives-webp-2026-10-18.md §3.1):
 *
 *  - tile (`tileKey`, 400 px wide, ~40 KB) — what every tile-sized consumer
 *    (My images grid, picker grids, the /i masonry) fetches via `?tile=1`;
 *  - view (`viewKey`, 1200 px long edge, 55–109 KB measured for a 1248×1824
 *    master) — what open views (the
 *    lightbox, /i, the private viewer, the chat gallery, the studio canvas)
 *    fetch via `?view=1` instead of the ~6 MB master.
 *
 * …and of a character avatar, written by `putAvatar` beside its master
 * (§3.2): `<hash>.avatar160` / `.avatar400` / `.avatar1200`, served by the avatar routes via
 * `?s=<width>` with the same master fallback.
 *
 * `/img/[hash]` serves both through the SAME authorization branches as the
 * master and falls back to the master when a derivative is missing — every
 * image delivered before a derivative existed has none, and nothing here ever
 * re-keys a master: the identity of an image stays the hash it was delivered
 * under (sha256 of the master bytes for anything written since 2026-10-27;
 * objects from before were PNG re-encoded in place under their original key,
 * so a reader must NEVER recompute a key from stored bytes).
 *
 * Best-effort by design: a failed derivative encode is reported and the image
 * still delivers — a derivative is a page-weight optimisation, never a delivery
 * gate. The MASTER encode is the one that is not best-effort: it runs before
 * the hash, so what is hashed, screened and stored is one and the same.
 */

/** The master is a full-size WebP: at q95 an AI render lands at ~7 % of its
 *  PNG (measured 2026-10-27 on 1248×1824 renders: 3.7–5.6 MB → 0.19–0.45 MB)
 *  and is visually indistinguishable (design §3: q85 is already SSIM 0.98–0.99).
 *  Shared by the delivery path, the upload re-encode (`reencodeImage`) and the
 *  one-off in-place conversion script, so there is ONE master quality. */
export const MASTER_QUALITY = 95;

/** Full-size, no resize, no metadata (sharp drops it unless `.withMetadata()`). */
export async function encodeMaster(bytes: Uint8Array): Promise<Uint8Array> {
  const out = await sharp(bytes).webp({ quality: MASTER_QUALITY }).toBuffer();
  return new Uint8Array(out);
}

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

/** In the tile's q78–85 band, not below it: an uploaded JPEG avatar has already
 *  been through one lossy generation before the PNG re-encode, so this WebP is
 *  its second (requirement §4.7 pitfall 4). */
export const AVATAR_DERIVATIVE_QUALITY = 80;

export async function encodeAvatarDerivative(bytes: Uint8Array, width: AvatarSize): Promise<Uint8Array> {
  const out = await sharp(bytes).resize({ width, withoutEnlargement: true }).webp({ quality: AVATAR_DERIVATIVE_QUALITY }).toBuffer();
  return new Uint8Array(out);
}

/** Encode + store every AVATAR_SIZES derivative of the avatar master `hash`.
 *  Per-width best-effort: one failure is reported and the others still land;
 *  never throws, so the master write that precedes it stays the only thing
 *  that can fail an avatar save. */
export async function putAvatarDerivatives(hash: string, bytes: Uint8Array): Promise<void> {
  for (const width of AVATAR_SIZES) {
    try {
      await putBlob(avatarKey(hash, width), await encodeAvatarDerivative(bytes, width), AVATAR_DERIVATIVE_CONTENT_TYPE);
    } catch (err) {
      reportError("avatars.derivative", err, { hash, width });
    }
  }
}
