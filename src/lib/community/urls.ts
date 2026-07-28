/**
 * Community URL builders — the ONE place a public community path is spelled
 * (fragility rule 3: two hand-built copies of a path always drift). §7.1 of the
 * community architecture grows this module with `slugify()` +
 * `characterUrl()`/`publishedChatUrl()`/`personaUrl()` when those pages ship;
 * profiles need no slug — the handle IS the identity.
 *
 * Pure + client-safe (no server imports), so pages, client components, tests and
 * canonical metadata all import the same builder.
 */

import { tagKey } from "@/lib/community/types";

/** Canonical profile path for a (normalized, lowercase) handle. */
export function profileUrl(handle: string): string {
  // Handles are [a-z0-9_] so encoding is a no-op today — belt-and-braces for the
  // day a caller passes something unvalidated.
  return `/u/${encodeURIComponent(handle)}`;
}

const SLUG_MAX = 60;

/**
 * §7.1 decorative slug: a PURE function of the display name — never stored,
 * never unique, never resolved (resolution is by id; a stale/absent/wrong slug
 * 308s to the canonical URL). NFKD strips diacritics; anything left that isn't
 * [a-z0-9] collapses to `-`.
 */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "") // combining marks left by NFKD
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/, "");
}

/** Canonical persona page path (§7). `name` omitted or unslugifiable (e.g. a
 *  fully non-Latin name) → the bare id path, which is equally canonical. */
export function personaUrl(publicId: string, name?: string): string {
  const slug = name ? slugify(name) : "";
  return slug ? `/p/${publicId}/${slug}` : `/p/${publicId}`;
}

/** Canonical character page path (§7) — slug from the character's name. */
export function characterUrl(publicId: string, name?: string): string {
  const slug = name ? slugify(name) : "";
  return slug ? `/c/${publicId}/${slug}` : `/c/${publicId}`;
}

/**
 * The image lightbox (slice 5c) — a VIEW of the character page, not a route of
 * its own: `?img=<publishedImageId>`. One share target per image without a new
 * public path, and the page's own gates, tombstone stub and 308 all apply
 * unchanged. `name` keeps the link canonical so it never bounces through the
 * slug redirect.
 */
export function characterImageUrl(
  characterPublicId: string,
  imagePublicId: string,
  name?: string,
): string {
  return `${characterUrl(characterPublicId, name)}?img=${encodeURIComponent(imagePublicId)}`;
}

/** Where "Start chat" points: the existing clone-then-chat entry, optionally
 *  pinned to a published VERSION (decision 18 — every version is chattable).
 *  `seq` omitted = the latest, which is what the hero CTA always uses. */
export function startChatUrl(publicId: string, seq?: number): string {
  const base = `/start/${encodeURIComponent(publicId)}`;
  return seq === undefined ? base : `${base}?v=${seq}`;
}

/** Canonical published-chat ("story", §7) page path — slug from the title. */
export function publishedChatUrl(publicId: string, title?: string): string {
  const slug = title ? slugify(title) : "";
  return slug ? `/s/${publicId}/${slug}` : `/s/${publicId}`;
}

/** The global image gallery (§7, slice 6c). A constant, but spelled once here
 *  so the nav entry, the page's own links and the tests share one string. */
export const GALLERY_PATH = "/gallery";

/**
 * Tag browse (§7, slice 6c). The path segment is the NORMALIZED key
 * (`tagKey()`: lowercase, alphanumerics only), never the display spelling —
 * "Sci-Fi", "sci fi" and "SciFi" are one tag and must be one URL. Callers pass
 * whatever spelling they are rendering; normalizing HERE is what stops six call
 * sites from each deciding differently. The display label is resolved from the
 * matched content at read time, so nothing is stored and a tag needs no table.
 */
export function tagUrl(rawTag: string): string {
  return `/t/${encodeURIComponent(tagKey(rawTag))}`;
}
