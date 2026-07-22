// The Discover page is ONE ranked grid: the themed shelves that used to sit
// above it (trending / new / staff picks / engaging) are now filter chips over
// that same grid, and the grid's default order is "Recommended".
//
// Both halves live here, pure and testable: the chip labels (single-sourced —
// the page tags cards with them as synthetic keywords, the toolbar renders them
// with an icon, and the filter compares lowercased, so a typo in either place
// would silently render a chip that matches nothing) and the ranking comparator.

/** The curated views, in chip-row order — they lead, ahead of segments + tags. */
export const VIEW_TRENDING = "Trending";
export const VIEW_NEW = "New";
export const VIEW_STAFF_PICKS = "Staff picks";
export const VIEW_ENGAGING = "Where the hours go";

export const DISCOVER_VIEWS = [
  VIEW_TRENDING,
  VIEW_NEW,
  VIEW_STAFF_PICKS,
  VIEW_ENGAGING,
] as const;

/** How many of the newest characters the ✨ New chip covers. Matches the cap the
 *  "New characters" shelf used to render, so the chip shows the same set. */
export const NEW_VIEW_SIZE = 16;

/** What "Recommended" needs to know about one catalog entry. */
export interface RankableCard {
  name: string;
  /** Position in the trending ranking; absent when the card isn't trending. */
  trendingRank?: number;
  /** Distinct lifetime chatters — the popularity signal. */
  popularity: number;
}

/**
 * The "Recommended" comparator: what's moving right now leads (the trending
 * ranking, in its own order), then the rest of the catalog by lifetime
 * popularity, then alphabetically so equal-signal cards never reshuffle
 * between renders.
 *
 * Deliberately NOT personalised: the viewer's own in-progress chats already own
 * the "Jump back in" row above the grid, so floating them up here too would
 * spend the best real estate on characters they've already found.
 */
export function compareRecommended(a: RankableCard, b: RankableCard): number {
  const ra = a.trendingRank ?? Number.POSITIVE_INFINITY;
  const rb = b.trendingRank ?? Number.POSITIVE_INFINITY;
  if (ra !== rb) return ra - rb;
  if (a.popularity !== b.popularity) return b.popularity - a.popularity;
  return a.name.localeCompare(b.name);
}
