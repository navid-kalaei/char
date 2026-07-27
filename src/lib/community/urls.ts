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
