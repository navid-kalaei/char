/**
 * The Discover cache tag — its own leaf module so both halves of the publish
 * story can bust it without importing each other. `public-library.ts` (Discover's
 * read layer) and `community/published-characters.ts` (the write path slice 5a
 * added) would otherwise form an import cycle.
 *
 * Bust with `revalidateTag(PUBLIC_LIBRARY_TAG, "max")` after ANY change to what
 * is public — publish, republish, unpublish, tombstone, tag edit. Since user
 * publishes land on Discover immediately (owner call 2026-07-27), a path that
 * forgets this looks to the publisher like the publish silently failed.
 */
export const PUBLIC_LIBRARY_TAG = "public-library";
