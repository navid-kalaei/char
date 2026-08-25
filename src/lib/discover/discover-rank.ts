// The Discover page is ONE ranked grid: the themed shelves that used to sit
// above it (trending / new / staff picks / engaging / most loved) are now filter
// chips over that same grid, and the grid's default order is "Recommended".
//
// Both halves live here, pure and testable: the chip labels (single-sourced —
// the page tags cards with them as synthetic keywords, the toolbar renders them
// with an icon, and the filter compares lowercased, so a typo in either place
// would silently render a chip that matches nothing) and the SORTS registry.

import { assertNever } from "@/lib/utils";

/** The curated views, in chip-row order — they lead, ahead of segments + tags. */
export const VIEW_TRENDING = "Trending";
export const VIEW_NEW = "New";
export const VIEW_LOVED = "Most loved";
export const VIEW_STAFF_PICKS = "Staff picks";
export const VIEW_ENGAGING = "Where the hours go";
export const VIEW_STORIES = "Has stories";

export const DISCOVER_VIEWS = [
  VIEW_TRENDING,
  VIEW_NEW,
  VIEW_LOVED,
  VIEW_STAFF_PICKS,
  VIEW_ENGAGING,
  VIEW_STORIES,
] as const;

/** How many of the newest characters the ✨ New chip covers. Matches the cap the
 *  "New characters" shelf used to render, so the chip shows the same set. */
export const NEW_VIEW_SIZE = 16;

// ── H3 family stacking ───────────────────────────────────────────────────────

/** The two fields stacking needs: who this card is, and who it remixed. */
export interface StackableCard {
  id: string;
  /** The catalog public id this card is a remix OF; absent for originals. */
  remixOfId?: string;
}

/** One grid cell: the best-ranked member of a family, plus the rest of the
 *  family that would otherwise have flooded the row beside it. */
export interface CardStack<T> {
  face: T;
  variants: T[];
}

/**
 * Collapse each remix family that CO-RANKS in one grid into a single cell
 * (H3/wireframe §07): the best performer shows, the rest ride a "+N variants"
 * affordance.
 *
 * The walk stops at the edge of the LIST, which is what makes this about
 * co-ranking rather than about lineage: the root is the highest ancestor present
 * here. When that ancestor is absent (filtered out, tombstoned, not loaded), its
 * id is still the grouping key — two siblings of a missing original are exactly
 * the near-identical pair the affordance exists for.
 *
 * Order is preserved: a family takes the position of its best-ranked member, so
 * stacking never promotes anything (H5 — a remix that outranks its original
 * keeps the slot it earned, with the original as one of its variants).
 */
export function stackFamilies<T extends StackableCard>(items: T[]): Array<CardStack<T>> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const rootOf = (item: T): string => {
    let current = item;
    // Bounded: chains are short and acyclic, but a payload is untrusted enough
    // that an unbounded walk is a hung render waiting to happen.
    for (let hops = 0; hops < 12; hops++) {
      const parent = current.remixOfId ? byId.get(current.remixOfId) : undefined;
      if (!parent || parent.id === current.id) break;
      current = parent;
    }
    return current.remixOfId ?? current.id;
  };

  const stacks: Array<CardStack<T>> = [];
  const byRoot = new Map<string, CardStack<T>>();
  for (const item of items) {
    const root = rootOf(item);
    const existing = byRoot.get(root);
    if (existing) {
      existing.variants.push(item);
      continue;
    }
    const stack: CardStack<T> = { face: item, variants: [] };
    byRoot.set(root, stack);
    stacks.push(stack);
  }
  return stacks;
}

/** What the sort comparators need to know about one catalog entry. */
export interface RankableCard {
  name: string;
  /** Position in the trending ranking; absent when the card isn't trending. */
  trendingRank?: number;
  /** Distinct lifetime chatters — the popularity signal. */
  popularity: number;
  /** Community reactions on the character (slice 5a) — the human signal. */
  reactions: number;
  /** Chats started from the character's public page / Discover. */
  chatStarted: number;
  /** When the card entered the catalog (ms epoch); 0 if unknown. */
  createdAt: number;
  /** The VIEWER's last activity with it (ms epoch); 0 = never used. */
  lastUsedAt: number;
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
export type RecommendableCard = Pick<RankableCard, "name" | "trendingRank" | "popularity">;

export function compareRecommended(a: RecommendableCard, b: RecommendableCard): number {
  const ra = a.trendingRank ?? Number.POSITIVE_INFINITY;
  const rb = b.trendingRank ?? Number.POSITIVE_INFINITY;
  if (ra !== rb) return ra - rb;
  if (a.popularity !== b.popularity) return b.popularity - a.popularity;
  return a.name.localeCompare(b.name);
}

/** Every count-style sort ends the same way: bigger first, then alphabetical so
 *  the long tail of equal-signal cards never reshuffles between renders. */
const byCount = (pick: (c: RankableCard) => number) => (a: RankableCard, b: RankableCard) =>
  pick(b) - pick(a) || a.name.localeCompare(b.name);

/**
 * The closed set of grid orderings. Label AND comparator live together on
 * purpose (fragility rule 5): the labels used to live in the toolbar and the
 * comparators in the browser, two parallel lists over one union — so adding a
 * sort meant remembering both, and a mismatch renders an option that sorts by
 * nothing. Now the toolbar maps over this registry and the browser looks the
 * comparator up by key.
 */
export const DISCOVER_SORTS = [
  "recommended",
  "loved",
  "popular",
  "chats",
  "recent",
  "newest",
  "az",
] as const;
export type SortKey = (typeof DISCOVER_SORTS)[number];

/** The order a bare `/` renders in — so the default view keeps a param-less URL. */
export const DEFAULT_DISCOVER_SORT: SortKey = "recommended";

/**
 * `?sort=` → a sort, falling back to the default for anything unknown. A stale
 * or hand-typed value must reorder nothing rather than render an unexplainable
 * grid. Pure, so the server page and the client hook parse it identically.
 */
export function parseDiscoverSort(raw: string | null | undefined): SortKey {
  return DISCOVER_SORTS.find((s) => s === raw) ?? DEFAULT_DISCOVER_SORT;
}

export function sortLabel(key: SortKey): string {
  switch (key) {
    case "recommended":
      return "Recommended";
    case "loved":
      return "Most loved";
    case "popular":
      return "Most popular";
    case "chats":
      return "Most chats";
    case "recent":
      return "Recently used";
    case "newest":
      return "Newest";
    case "az":
      return "A–Z";
    default:
      return assertNever(key);
  }
}

export function sortComparator(key: SortKey): (a: RankableCard, b: RankableCard) => number {
  switch (key) {
    case "recommended":
      return compareRecommended;
    case "loved":
      return byCount((c) => c.reactions);
    case "popular":
      return byCount((c) => c.popularity);
    case "chats":
      return byCount((c) => c.chatStarted);
    case "recent":
      // Characters the viewer has used float up (most-recent first); the rest
      // fall back to alphabetical so the long tail stays stable.
      return byCount((c) => c.lastUsedAt);
    case "newest":
      return byCount((c) => c.createdAt);
    case "az":
      return (a, b) => a.name.localeCompare(b.name);
    default:
      return assertNever(key);
  }
}
