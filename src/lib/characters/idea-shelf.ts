import type { CreatorIdeaWire } from "@/lib/characters/creator-schema";

/** How many casts /characters previews before "See all" hands off to /ideas. */
export const SHELF_PREVIEW_LIMIT = 3;

export interface ShelfPreview {
  shown: CreatorIdeaWire[];
  /** Every idea with a cast — the "See all N" count. */
  total: number;
}

/**
 * The /characters casts preview: a capped slice of the /ideas shelf, not a
 * second copy of it. Finished characters already sit in the grid below
 * (birth-at-ready), so the casts that NEED the user — still building, or
 * stalled waiting for a retry — go first; an in-flight build has no other face
 * on the page. The rest keep `listIdeas`' newest-first order.
 */
export function pickShelfIdeas(
  ideas: readonly CreatorIdeaWire[],
  limit = SHELF_PREVIEW_LIMIT,
): ShelfPreview {
  const cast = ideas.filter((i) => i.castCount >= 1);
  const needsYou = (i: CreatorIdeaWire) => i.stalledCount > 0 || i.buildingCount > 0;
  // `sort` is stable (ES2019), so each group keeps its incoming order.
  const shown = cast.sort((a, b) => Number(needsYou(b)) - Number(needsYou(a))).slice(0, limit);
  return { shown, total: cast.length };
}
