// The pure row builder for the studio home's finder (studio-finder.tsx): which
// groups show for a scope + query, in what order, with what meta. Pure so the
// grouping is unit-tested without a DOM, the same split as
// studio-picker-sections.ts. Both groups are server lists in the server's
// order (the own group's prefix → substring → elsewhere rank is SQL's).

import { formatRelativeTime } from "@/lib/relative-time";
import { searchTerms } from "@/lib/search-terms";
import { compactCount } from "@/lib/utils";
import { formatPriceUsd } from "@/lib/community/character-pricing";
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
  | { kind: "create"; id: string }
  // A server group's paging rows: the next page, or — when its first page
  // failed — a retry. Rows, not buttons, so ↑/↓ + Enter reach them.
  | { kind: "more"; id: string; group: ServerGroup }
  | { kind: "retry"; id: string; group: ServerGroup };

type ServerGroup = "mine" | "community";

/** The finder's own-character data: one server-searched list (`GET
 *  /api/characters?shape=studio&q=`), or — unsearched — the page's first rows
 *  in the studio order until more are asked for. */
export interface FinderMine {
  rows: readonly StudioPickerCharacter[];
  /** The server's count for the current query (the library count unsearched). */
  total: number;
  /** The current query's first page failed (rule 13). */
  failed: boolean;
  /** The current query's first page is in flight with nothing to show: the
   *  label carries no count (a "0 matches" there would be a guess). */
  pending?: boolean;
}

/** The finder's community data: one server-searched list (`GET
 *  /api/studio/community?q=`), never the rows the page rendered with
 *  filtered in the browser. */
export interface FinderCommunity {
  /** The pages held, in the server's order. */
  rows: readonly StudioCommunityCharacter[];
  /** The server's count for the current query (same predicate as the rows). */
  total: number;
  /** Anyone opted in at all — the launch-empty test. */
  any: boolean;
  /** The current query's first page failed (rule 13). */
  failed: boolean;
  /** The current query's first page is in flight with nothing to show: the
   *  label carries no count (a "0 matches" there would be a guess). */
  pending?: boolean;
}

export interface FinderGroup {
  key: "mine" | "community" | "create";
  /** Absent for the create group (a single self-explanatory row). */
  label?: string;
  rows: FinderRow[];
  /** Rule 13: the group's read FAILED — it says so (and offers a retry row)
   *  instead of rendering as "none" / "nobody opted in". */
  failed?: true;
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
  // A paid character this viewer has not unlocked says so FIRST: picking it
  // leads to the unlock dialog, and a tile that hid that would be a surprise.
  const price = c.price ? `${formatPriceUsd(c.price.priceMicro)} to unlock · ` : "";
  return `${price}${c.creatorHandle ? `@${c.creatorHandle} · ` : ""}${compactCount(c.popularity)}`;
}

export function buildFinderGroups(args: {
  /** The SETTLED query — the one the server lists answer. */
  query: string;
  scope: FinderScope;
  mine: FinderMine;
  community: FinderCommunity;
}): FinderGroup[] {
  const terms = searchTerms(args.query);
  const needle = terms.length > 0;
  const groups: FinderGroup[] = [];

  if (args.scope !== "community") {
    // Server order: ranked under a query; unsearched, the studio order (the
    // first row being the resume door).
    const m = args.mine;
    if (m.failed) {
      groups.push({
        key: "mine",
        label: "My characters",
        rows: [{ kind: "retry", id: "mine-retry", group: "mine" }],
        failed: true,
      });
    } else {
      groups.push({
        key: "mine",
        label: m.pending
          ? "My characters"
          : needle
            ? `My characters · ${m.total} ${m.total === 1 ? "match" : "matches"}`
            : `My characters · ${m.total}`,
        rows: [
          ...m.rows.map(
            (c, i): FinderRow => ({
              kind: "mine",
              id: `mine-${c.ref}`,
              ref: c.ref,
              name: c.name,
              avatarPath: c.avatarPath,
              meta:
                !needle && i === 0 && c.studioUsedAt > 0
                  ? `Continue · ${formatRelativeTime(c.studioUsedAt)}`
                  : mineMeta(c),
            }),
          ),
          ...(m.rows.length < m.total ? [{ kind: "more", id: "mine-more", group: "mine" } as const] : []),
        ],
      });
    }
  }

  if (args.scope !== "mine") {
    const c = args.community;
    if (c.failed) {
      groups.push({
        key: "community",
        label: "From the community",
        rows: [{ kind: "retry", id: "community-retry", group: "community" }],
        failed: true,
      });
    } else if (c.rows.length > 0 || (needle && c.any)) {
      // Launch-empty reality: nothing to show and nothing to say → no group.
      // Under a query the group shows its zero so the user sees it was searched.
      groups.push({
        key: "community",
        label: needle
          ? `From the community · ${c.total} ${c.total === 1 ? "match" : "matches"}`
          : `From the community · ${c.total}`,
        rows: [
          ...c.rows.map(
            (r): FinderRow => ({
              kind: "community",
              id: `community-${r.publicId}`,
              publicId: r.publicId,
              name: r.name,
              avatarPath: r.avatarPath,
              meta: communityMeta(r),
            }),
          ),
          ...(c.rows.length < c.total ? [{ kind: "more", id: "community-more", group: "community" } as const] : []),
        ],
      });
    }
  }

  // A search that finds nothing must hand over the next step, and the door to
  // a new character belongs in the list even when it finds plenty.
  groups.push({ key: "create", rows: [{ kind: "create", id: "create" }] });
  return groups;
}
