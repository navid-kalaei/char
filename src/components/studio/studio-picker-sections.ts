// Pure section builder for the studio character picker — the
// model-picker-sections pattern: no React, unit-tested without a DOM.
// Sections: MY CHARACTERS (capped, last-used first) / RECENT / FAVORITES;
// a search query collapses everything to one ranked Results section.

import { matchesAllTerms, normalizeQuery, searchTerms } from "@/lib/search-terms";
import type {
  StudioCommunityCharacter,
  StudioCommunityList,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";

/** Rows shown per section before "view all" expands it. */
export const SECTION_CAP = 5;

export interface PickerSection {
  key: "results" | "mine" | "recent" | "favorites";
  label: string;
  rows: StudioPickerCharacter[];
  /** Rows hidden behind "view all" (0 = fully shown). */
  more: number;
}

const byLastUsed = (a: StudioPickerCharacter, b: StudioPickerCharacter) =>
  b.lastUsedAt - a.lastUsedAt || a.name.localeCompare(b.name);

export function buildStudioSections(args: {
  query: string;
  characters: StudioPickerCharacter[];
  /** Section keys the user expanded via "view all". */
  expanded?: ReadonlySet<string>;
}): PickerSection[] {
  const terms = searchTerms(args.query);
  const all = [...args.characters].sort(byLastUsed);

  if (terms.length > 0) {
    // Name hits lead (prefix, then substring, on the whole query); a row that
    // matches only through the card's other text (`searchText` — every word,
    // any field) comes after both.
    const phrase = normalizeQuery(args.query).toLowerCase();
    const starts: StudioPickerCharacter[] = [];
    const contains: StudioPickerCharacter[] = [];
    const elsewhere: StudioPickerCharacter[] = [];
    for (const c of all) {
      const name = c.name.toLowerCase();
      if (name.startsWith(phrase)) starts.push(c);
      else if (name.includes(phrase)) contains.push(c);
      else if (matchesAllTerms(c.searchText, terms)) elsewhere.push(c);
    }
    return [
      { key: "results", label: "Results", rows: [...starts, ...contains, ...elsewhere], more: 0 },
    ];
  }

  const cap = (key: PickerSection["key"], rows: StudioPickerCharacter[]): PickerSection => {
    const open = args.expanded?.has(key) ?? false;
    const shown = open ? rows : rows.slice(0, SECTION_CAP);
    return {
      key,
      label:
        key === "mine"
          ? `My characters · ${rows.length}`
          : key === "recent"
            ? "Recent"
            : "Favorites",
      rows: shown,
      more: rows.length - shown.length,
    };
  };

  const sections: PickerSection[] = [cap("mine", all)];
  const recent = all.filter((c) => c.lastUsedAt > 0);
  if (recent.length > 0) sections.push(cap("recent", recent));
  const favorites = all.filter((c) => c.favorite);
  if (favorites.length > 0) sections.push(cap("favorites", favorites));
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
