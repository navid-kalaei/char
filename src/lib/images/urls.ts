import { resolveAppUrl } from "@/lib/billing/app-url";
import { slugify } from "@/lib/community/urls";
import { withParam } from "@/lib/url-params";

/**
 * The one place the image URL shape is written down (fragility rule 3). Anything
 * that emits, purges, or allowlists an image URL derives it from here — the
 * `src/proxy.ts` public-path entry is the deliberate exception (that file stays a
 * dependency-free leaf and carries the literal with a pointer to this module).
 */
export const IMAGE_PATH_PREFIX = "/img/";

/**
 * An image key is the sha256 hex of its bytes — nothing else is ever a valid
 * hash. One definition, used by the store (where it also keeps the dev
 * fallback's path join inside `data/blobs`), the serving route, and the
 * provenance lookup.
 */
const HASH_RE = /^[a-f0-9]{64}$/;

export function isImageHash(hash: string): boolean {
  return HASH_RE.test(hash);
}

/** Site-relative path an <img src> uses. */
export function imagePath(hash: string): string {
  return `${IMAGE_PATH_PREFIX}${hash}`;
}

/** Absolute URL — what the Cloudflare purge API and OG tags need. */
export function imageUrl(hash: string): string {
  return `${resolveAppUrl()}${imagePath(hash)}`;
}

/** `?tile=1` selects the ~40 KB WebP derivative (`lib/images/tiles.ts`) — same
 *  route, same authorization, PNG fallback when the tile is missing. Tile-sized
 *  consumers use this; full-size views, the lightbox, OG and the avatar
 *  crossover stay on `imagePath`. */
export const IMAGE_TILE_PARAM = "tile";

export function imageTilePath(hash: string): string {
  return withParam(imagePath(hash), IMAGE_TILE_PARAM, "1");
}

/** The tile's absolute URL — the edge caches by full URL, so a purge names both. */
export function imageTileUrl(hash: string): string {
  return `${resolveAppUrl()}${imageTilePath(hash)}`;
}

/**
 * Human filename for a saved image: the character's name (slugified) plus a
 * content-hash prefix. The prefix is the dedup trait — purely machine-derived
 * (sha256 of the bytes, no model involved), stable for the same image, and
 * different for any two different ones, so a downloads folder never collides
 * on `name (1).png`-style duplicates. Every download control imports this —
 * the browser's default (the bare 64-char hash) is never a user-facing name.
 */
export function imageDownloadName(subjectName: string, hash: string): string {
  const slug = slugify(subjectName);
  return `${slug || "image"}-${hash.slice(0, 8)}.png`;
}
