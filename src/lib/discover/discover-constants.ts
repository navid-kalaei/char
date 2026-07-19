// Shared constants for the Discover surfaces (trending / popularity / engaging /
// gender segments / public library). Single-sourced here (fragility rule 3) —
// each used to be re-declared per module with a comment claiming it "matches the
// others"; the drift-guard in discover-constants.test.ts keeps the bare literals
// from creeping back.

/**
 * k-anonymity privacy floor: minimum distinct users a character needs before a
 * usage-derived ranking may surface it. Doubles as a quality floor (a shared
 * pattern, not one person's habit) and a privacy floor (no individual's behavior
 * is exposed). Used by the gender segments and the engaging shelf. Trending's
 * MIN_RECENT_USERS = 2 is deliberately different (a velocity noise floor, not a
 * privacy floor) — do not merge it into this.
 */
export const DISCOVER_PRIVACY_MIN_USERS = 3;

/** unstable_cache revalidate window (seconds) for every Discover ranking and the
 * public library — one window so the shelves and the catalog can't drift onto
 * different staleness. */
export const DISCOVER_REVALIDATE_SEC = 300;

/** How many ranked ids each Discover shelf keeps (trending / engaging / per-gender
 * segment) — feeds the capped row. */
export const DISCOVER_SHELF_SIZE = 40;
