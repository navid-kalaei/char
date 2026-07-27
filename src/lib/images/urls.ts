import { resolveAppUrl } from "@/lib/billing/app-url";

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
