// Pure section builder for the studio character picker — the
// model-picker-sections pattern: no React, unit-tested without a DOM.
// Sections: MY CHARACTERS · n / RECENT / FAVORITES, built from the bounded
// rows the server rendered (`loadPickerCharacters`). A search is not a
// section here: it is a server request (`useStudioMine`), ranked in SQL.

import type {
  StudioCommunityCharacter,
  StudioCommunityList,
  StudioPickerSectionsData,
} from "@/lib/studio/studio-schema";

/** Rows per section the server renders; "view all" pages the rest of MY
 *  CHARACTERS from `GET /api/characters?shape=studio`. */
export const SECTION_CAP = 5;

export interface PickerSection {
  key: "mine" | "recent" | "favorites";
  label: string;
  rows: StudioPickerSectionsData["mine"]["items"];
  /** Rows past these (0 = fully shown). Only MY CHARACTERS has a "view all":
   *  Recent is its used prefix in the same order, and Favorites past the cap
   *  are reachable there and by search (owner call, 2026-10-12). */
  more: number;
}

export function buildStudioSections(data: StudioPickerSectionsData): PickerSection[] {
  const { mine, favorites } = data;
  const sections: PickerSection[] = [
    {
      key: "mine",
      label: `My characters · ${mine.total}`,
      rows: mine.items,
      more: Math.max(0, mine.total - mine.items.length),
    },
  ];
  // The studio order puts every used character (a studio session or a real
  // chat) before every unused one, so Recent is the first rows' used prefix.
  const recent = mine.items.filter((c) => c.lastUsedAt > 0);
  if (recent.length > 0) sections.push({ key: "recent", label: "Recent", rows: recent, more: 0 });
  if (favorites.items.length > 0) {
    sections.push({ key: "favorites", label: "Favorites", rows: favorites.items, more: 0 });
  }
  return sections;
}

export interface CommunityPickerSection {
  label: string;
  rows: StudioCommunityCharacter[];
  /** Rows beyond the cap — the "browse all" affordance's count. */
  more: number;
}

/**
 * The picker's FROM THE COMMUNITY section (slice 4). Hidden (`null`) for both
 * a failed load (`community === null`) and launch-empty (no rows): an inline
 * section that can't sell anything shouldn't render, and the browse modal is
 * where empty-vs-failed explains itself (rule 13). Input is ranked
 * server-side — rows keep its order, no sorting here.
 */
export function buildCommunitySection(
  community: StudioCommunityList | null,
): CommunityPickerSection | null {
  if (!community || community.items.length === 0) return null;
  const rows = community.items.slice(0, SECTION_CAP);
  return { label: "From the community", rows, more: community.total - rows.length };
}
