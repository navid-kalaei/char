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
import { buildSearchParams } from "@/lib/url-params";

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

/**
 * Where the clone-then-go entry lands. A CLOSED set of two literals, because
 * `/start` must never take a caller-supplied redirect (rule 9): "chat" is the
 * historical behaviour, "images" is Discover's ✨ Generate images door, which
 * needs the identical clone + 18+ + onboarding gates and differs only in the
 * final hop.
 */
export type StartDestination = "chat" | "images";

/** Where "Start chat" points: the existing clone-then-chat entry, optionally
 *  pinned to a published VERSION (decision 18 — every version is chattable).
 *  `seq` omitted = the latest, which is what the hero CTA always uses. */
export function startChatUrl(publicId: string, seq?: number): string {
  return startUrl(publicId, { version: seq });
}

/** The general form of {@link startChatUrl} — same entry, explicit landing. */
export function startUrl(
  publicId: string,
  opts?: { version?: number | undefined; to?: StartDestination },
): string {
  const base = `/start/${encodeURIComponent(publicId)}`;
  const query = buildSearchParams([{ key: "version" }, { key: "to", default: "chat" }], {
    version: opts?.version,
    to: opts?.to,
  });
  return query ? `${base}?${query}` : base;
}

/** Canonical published-chat ("story", §7) page path — slug from the title. */
export function publishedChatUrl(publicId: string, title?: string): string {
  const slug = title ? slugify(title) : "";
  return slug ? `/s/${publicId}/${slug}` : `/s/${publicId}`;
}

/** The global image gallery (§7, slice 6c). A constant, but spelled once here
 *  so the nav entry, the page's own links and the tests share one string. */
export const GALLERY_PATH = "/gallery";

/** The private saved-content page (§7, slice 6a; nav entry slice 8). */
export const FAVORITES_PATH = "/favorites";

/** The notifications inbox (§7, slice 6b). */
export const INBOX_PATH = "/inbox";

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

/* ── OG link-preview cards (§8, slice 8) ─────────────────────────────────── */

/**
 * The OG card kinds, spelled as the SAME one-letter namespaces the pages use
 * (§7) so `/c/<id>` ↔ `/og/c/<id>` is obvious at a glance. Two do not map to a
 * page prefix and are called out here rather than guessed at a call site:
 *
 *  - `i` — the image lightbox, a VIEW of `/c/[id]` (`?img=`), so it has no page
 *    namespace of its own but still needs its own card;
 *  - `g` — the global gallery. Its id is the SORT (`top`/`new`), matching the
 *    `entity_id` convention `analytics.ts` already set for the same surface.
 *
 * (`t` is a real page prefix; its id is the normalized `tagKey()`, exactly as
 * `/t/[tag]` resolves.)
 */
export const OG_KINDS = ["c", "s", "p", "u", "i", "g", "t"] as const;
export type OgKind = (typeof OG_KINDS)[number];

/** Prefix kept beside the builders so `proxy.ts`'s allowlist, the route, the
 *  pages' metadata and the tests all mean the same path. */
export const OG_PATH_PREFIX = "/og/";

export function isOgKind(value: string): value is OgKind {
  return (OG_KINDS as readonly string[]).includes(value);
}

/**
 * The card image for one public surface. Public alongside its page (§8): an OG
 * scraper carries no cookie, so this must be reachable logged-out — and it never
 * emits explicit imagery (decision 16: a flagged subject gets the blurred
 * variant, which the route decides from the stored classification, never from
 * the caller).
 */
export function ogImageUrl(kind: OgKind, id: string): string {
  return `${OG_PATH_PREFIX}${kind}/${encodeURIComponent(id)}`;
}
