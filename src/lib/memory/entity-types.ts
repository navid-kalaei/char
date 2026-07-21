// The memory tier's entity vocabulary, in a PURE LEAF module (imports nothing).
//
// It lives here rather than in chat-memory-entities.ts because that module pulls
// in the db client and so can never be bundled for the browser — while
// lib/validators.ts, which validates the same field off the wire, is client-side
// by definition. Without a shared leaf the two ends each spelled the list out and
// nothing failed when they diverged.
//
// Same pattern as lib/discover/discover-constants.ts.

/** The closed set of things the extractor is allowed to remember. */
export const ENTITY_TYPES = ["character", "location", "fact"] as const;

/** Derived from the array, never the other way round: dropping a member is then
 *  a compile error at every switch/enum instead of a silently shorter list. */
export type EntityType = (typeof ENTITY_TYPES)[number];
