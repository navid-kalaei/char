// The pure row builder for the studio home's finder (studio-finder.tsx): which
// groups show for a scope + query, in what order, with what meta. Pure so the
// grouping/ranking is unit-tested without a DOM, the same split as
// studio-picker-sections.ts (whose prefix-before-substring ranking it reuses).

import { buildStudioSections } from "@/components/studio/studio-picker-sections";
import { formatRelativeTime } from "@/lib/relative-time";
import { compactCount } from "@/lib/utils";
import type {
  StudioCommunityCharacter,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";

/** Which groups the finder shows. `mine` / `community` are what the page's
 *  "View all" and "Browse all" doors open it with; `all` is the default. */
export type FinderScope = "all" | "mine" | "community";

export type FinderRow =
  | {
      kind: "mine";
      id: string;
      ref: string;
      name: string;
      avatarPath: string;
      meta: string;
    }
  | {
      kind: "community";
      id: string;
      publicId: string;
      name: string;
      avatarPath: string;
      meta: string;
    }
  | { kind: "create"; id: string };

export interface FinderGroup {
  key: "mine" | "community" | "create";
  /** Absent for the create group (a single self-explanatory row). */
  label?: string;
  rows: FinderRow[];
  /** Rule 13: the community read FAILED — the group says so instead of
   *  rendering as "nobody opted in". Only ever set on the community group. */
  failed?: true;
}

/** Studio recency leads (the first card/row is the resume door), chat recency
 *  breaks ties so a character you only ever chatted with still surfaces. ONE
 *  definition for the home's cast row and the finder's list. */
export function sortByStudioRecency(
  characters: readonly StudioPickerCharacter[],
): StudioPickerCharacter[] {
  return [...characters].sort(
    (a, b) =>
      b.studioUsedAt - a.studioUsedAt ||
      b.lastUsedAt - a.lastUsedAt ||
      a.name.localeCompare(b.name),
  );
}

/** The cast tile's meta line: "3 images · Aug 27" / "no images yet". */
export function mineMeta(c: StudioPickerCharacter): string {
  const when = c.lastUsedAt > 0 ? ` · ${formatRelativeTime(c.lastUsedAt)}` : "";
  return c.imageCount > 0
    ? `${c.imageCount} ${c.imageCount === 1 ? "image" : "images"}${when}`
    : `no images yet${when}`;
}

/** A community tile/row's meta line: "@creator · 12k". */
export function communityMeta(c: StudioCommunityCharacter): string {
  return `${c.creatorHandle ? `@${c.creatorHandle} · ` : ""}${compactCount(c.popularity)}`;
}

export function matchesCommunity(
  c: StudioCommunityCharacter,
  needle: string,
): boolean {
  return (
    c.name.toLowerCase().includes(needle) ||
    (c.creatorHandle ?? "").toLowerCase().includes(needle) ||
    c.tags.some((t) => t.toLowerCase().includes(needle))
  );
}

export function buildFinderGroups(args: {
  query: string;
  scope: FinderScope;
  characters: readonly StudioPickerCharacter[];
  community: readonly StudioCommunityCharacter[] | null;
}): FinderGroup[] {
  const needle = args.query.trim().toLowerCase();
  const groups: FinderGroup[] = [];

  if (args.scope !== "community") {
    // With a query: prefix hits before substring hits (the picker's ranking).
    // Without: studio recency, the first row being the resume door.
    const rows = needle
      ? (buildStudioSections({
          query: needle,
          characters: [...args.characters],
        })[0]?.rows ?? [])
      : sortByStudioRecency(args.characters);
    groups.push({
      key: "mine",
      label: needle
        ? `My characters · ${rows.length} ${rows.length === 1 ? "match" : "matches"}`
        : `My characters · ${rows.length}`,
      rows: rows.map((c, i) => ({
        kind: "mine",
        id: `mine-${c.ref}`,
        ref: c.ref,
        name: c.name,
        avatarPath: c.avatarPath,
        meta:
          !needle && i === 0 && c.studioUsedAt > 0
            ? `Continue · ${formatRelativeTime(c.studioUsedAt)}`
            : mineMeta(c),
      })),
    });
  }

  if (args.scope !== "mine") {
    if (args.community === null) {
      groups.push({
        key: "community",
        label: "From the community",
        rows: [],
        failed: true,
      });
    } else {
      const rows = needle
        ? args.community.filter((c) => matchesCommunity(c, needle))
        : args.community;
      // Launch-empty reality: nothing to show and nothing to say → no group.
      // Under a query the group shows its zero so the user sees it was searched.
      if (rows.length > 0 || (needle && args.community.length > 0)) {
        groups.push({
          key: "community",
          label: needle
            ? `From the community · ${rows.length} ${rows.length === 1 ? "match" : "matches"}`
            : `From the community · ${rows.length}`,
          rows: rows.map((c) => ({
            kind: "community",
            id: `community-${c.publicId}`,
            publicId: c.publicId,
            name: c.name,
            avatarPath: c.avatarPath,
            meta: communityMeta(c),
          })),
        });
      }
    }
  }

  // A search that finds nothing must hand over the next step, and the door to
  // a new character belongs in the list even when it finds plenty.
  groups.push({ key: "create", rows: [{ kind: "create", id: "create" }] });
  return groups;
}
