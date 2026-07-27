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

/** Canonical published-chat ("story", §7) page path — slug from the title. */
export function publishedChatUrl(publicId: string, title?: string): string {
  const slug = title ? slugify(title) : "";
  return slug ? `/s/${publicId}/${slug}` : `/s/${publicId}`;
}
