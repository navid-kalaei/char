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
 * second copy of it — so it keeps `listIdeas`' newest-first order, the same
 * order /ideas opens in. It once ranked stalled/building casts first, which
 * pinned months-old failed drafts above today's casts (mobile M-23); a stalled
 * cast still says so on its card and is one tap away in /ideas.
 */
export function pickShelfIdeas(
  ideas: readonly CreatorIdeaWire[],
  limit = SHELF_PREVIEW_LIMIT,
): ShelfPreview {
  const cast = ideas.filter((i) => i.castCount >= 1);
  return { shown: cast.slice(0, limit), total: cast.length };
}
