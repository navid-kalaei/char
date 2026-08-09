/**
 * The GLOBAL image gallery — `/gallery` (community §7, Epic F, retention
 * wireframe §1).
 *
 * Two things live here, because they are the same decision seen from two sides:
 * what the surface SHOWS, and whether the surface is offered at all.
 *
 * **What it shows.** Every live publication, platform-wide, ranked Top or New.
 * Note what is NOT filtered: `hidden_by_character_creator`. A hide is decision
 * 19's PAGE curation — the character's creator saying "not on my page" — and it
 * has never meant "gone" (the publisher's profile tab keeps showing it, 5c). The
 * global gallery is the publisher's shelf, not the character's, so it keeps them
 * too. `removed_at` is the only exclusion, because a tombstone IS "gone" (§5).
 *
 * **Whether it is offered.** Two gates, decided by the owner 2026-07-28:
 *   1. `CHAR_GALLERY` — the launch flag. OFF (the default) means the page 404s
 *      as if it did not exist, so the code can ship dark and be turned on
 *      without a deploy. `/t/[tag]` is deliberately NOT behind it: tag chips
 *      link there from Discover and every character page, and a flag that
 *      turned those into dead links would be worse than no flag.
 *   2. `GALLERY_NAV_MIN_IMAGES` — the volume threshold. The flag can be on
 *      (page reachable, shareable, indexable) while the sidebar entry stays
 *      hidden until there is a screenful of art behind it. A permanent nav slot
 *      leading to four images teaches the visitor the surface is empty.
 */

import { isNull, sql } from "drizzle-orm";
import { db, publishedImage } from "@/db/index";
import { numEnv, truthyEnv } from "@/lib/env-flags";
import { liveOnly as imageLive } from "@/lib/community/published-images";
import { imagePath } from "@/lib/images/urls";
import type { GallerySort } from "@/lib/community/types";
import { assertNever } from "@/lib/utils";

/**
 * How many tiles the page renders. The whole set is server-rendered and the
 * client reveals it progressively (Discover's pattern) — no cursor endpoint, no
 * public mutation surface, and the masonry works with JS off.
 *
 * ponytail: a flat cap with the count disclosed, exactly like the 5c gallery and
 * the 4b comment list. The upgrade path when it bites is a `?before=` cursor on
 * `published_image_live_recent_idx`, which the New sort already orders by.
 */
export const GALLERY_FEED_CAP = 240;

/**
 * Live published images before the sidebar entry appears (owner call
 * 2026-07-28). 24 = one full desktop masonry screen (4 columns × 6 rows), which
 * is the point at which the page reads as a place rather than as a stub.
 * Env-tunable (floor 1) so a dev/staging instance with a handful of images can
 * still surface the nav entry.
 */
export const GALLERY_NAV_MIN_IMAGES = Math.max(
  1,
  numEnv(process.env.CHAR_GALLERY_NAV_MIN, 24),
);

/** The launch flag. Default OFF — this is a gate you turn ON at launch, so an
 *  unset var must not mean "live". */
export function galleryEnabled(): boolean {
  return truthyEnv(process.env.CHAR_GALLERY);
}

export interface GalleryTile {
  publicId: string;
  /** The character page the lightbox lives on (`/c/[id]?img=…`). */
  characterPublicId: string;
  /** `/img/<hash>` — the route's published branch (public, cacheable). */
  url: string;
  explicit: boolean;
  publishedAt: number;
  /**
   * Total reactions across every emoji — the ♥ overlay AND the Top ranking, from
   * the same query. Computing it here rather than fanning out to
   * `readReactionsForTargets` afterwards is what keeps the page at one gallery
   * query: the tile shows a total, never a per-emoji breakdown.
   */
  reactionCount: number;
}

// The count arrives from Postgres as a bigint, which node-postgres hands back as
// a STRING — typed honestly and coerced at the boundary (rule 4's spirit: never
// assume a driver's shape).
type FeedRow = {
  public_id: string;
  character_public_id: string;
  hash: string;
  explicit: boolean;
  published_at: string | number;
  reactions: string | number;
};

/**
 * The feed. ONE query per sort, differing only in ORDER BY:
 *
 *  - **New** walks `published_image_live_recent_idx` backwards — an index scan
 *    that stops at the cap.
 *  - **Top** joins the reaction totals. The aggregate is a leading-column match
 *    on the `reaction` PK (`target_kind, target_id, …`), so it is an index-only
 *    scan of just the image slice — the same shape Discover's "Most loved" has
 *    used since 5a. Ties break by recency, so a wall of zero-reaction images is
 *    still ordered like New instead of arbitrarily.
 *
 * EXPLAINed at 200k rows / 100k live (rule 14): New is an index scan that stops
 * at the cap (0.06 ms); Top walks the same index and top-N heapsorts the live
 * set (~30 ms), because no index can order by a count that lives in another
 * table. That is the honest cost of a real ranking and it is fine for a browse
 * page — deliberately NOT cached, so a publisher sees their image the moment
 * they publish it.
 * ponytail: if Top ever gets slow, denormalize `reaction_count` onto
 * `published_image` (the reaction write path is one function) rather than
 * caching, which would cost New its immediacy for a problem New does not have.
 */
export function listGallery(sort: GallerySort): Promise<GalleryTile[]> {
  return queryGallery(sort, GALLERY_FEED_CAP, null);
}

/**
 * The same feed, scoped to a set of characters — the image half of `/t/[tag]`
 * (wireframe §4a). Images carry no tags of their own; an image is "under
 * #tsundere" because the CHARACTER it depicts is, which is also why this takes
 * resolved character ids rather than a tag: the tag → characters step already
 * happened against the cached catalog.
 */
export function listGalleryForCharacters(
  characterPublicIds: string[],
  sort: GallerySort,
  limit: number,
): Promise<GalleryTile[]> {
  if (characterPublicIds.length === 0) return Promise.resolve([]);
  return queryGallery(sort, limit, characterPublicIds);
}

async function queryGallery(
  sort: GallerySort,
  limit: number,
  characterPublicIds: string[] | null,
): Promise<GalleryTile[]> {
  const order =
    sort === "top"
      ? sql`COALESCE(r.n, 0) DESC, pi.published_at DESC`
      : sort === "new"
        ? sql`pi.published_at DESC`
        : assertNever(sort);

  // Each id is its own bind parameter via sql.join — never a JS array
  // interpolated into the template, which drizzle expands into placeholders that
  // do not match `= ANY(…::text[])` (fragility rule 15's exact trap).
  const scope = characterPublicIds
    ? sql` AND pi.character_public_id IN (${sql.join(
        characterPublicIds.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : sql``;

  const { rows } = await db.execute<FeedRow>(sql`
    SELECT pi.public_id,
           pi.character_public_id,
           pi.hash,
           pi.explicit,
           pi.published_at,
           COALESCE(r.n, 0) AS reactions
      FROM published_image pi
      -- The tile's only destination is its character page (the lightbox IS that
      -- page, §3.3), so an image whose character has left the live catalog is a
      -- tile that leads to a 404. Removal already cascades to images (§5), but an
      -- ADMIN ARCHIVE does not — this join is what covers the gap. It is an
      -- INNER JOIN on the catalog PK, and it is deliberately SQL rather than a
      -- post-filter against the cached Discover payload: a browse page must not
      -- inherit another surface's staleness window.
      INNER JOIN published_character pc
              ON pc.public_id = pi.character_public_id
             AND pc.archived_at IS NULL
             AND pc.removed_at IS NULL
      LEFT JOIN (
        SELECT target_id, count(*) AS n
          FROM reaction
         WHERE target_kind = 'image'
         GROUP BY target_id
      ) r ON r.target_id = pi.public_id
     WHERE pi.removed_at IS NULL${scope}
     ORDER BY ${order}
     LIMIT ${limit}
  `);

  return rows.map((r) => ({
    publicId: String(r.public_id),
    characterPublicId: String(r.character_public_id),
    url: imagePath(String(r.hash)),
    explicit: Boolean(r.explicit),
    publishedAt: Number(r.published_at),
    reactionCount: Number(r.reactions),
  }));
}

/**
 * Whether the sidebar offers Gallery: the launch flag AND the volume threshold.
 *
 * This is read by the app SHELL — all three AppNav mounts, i.e. nearly every
 * page in the product — so it deliberately does NOT count. Asking "is there a
 * 24th live image" walks exactly 24 entries of
 * `published_image_live_recent_idx` and stops; a `count(*)` would read the whole
 * live set to answer a yes/no question, and it is the difference between O(24)
 * and O(n) on every navigation. That is also why there is no cache here:
 * uncached and O(24) beats cached and stale, and the gate stays honest the
 * moment the 24th image lands.
 *
 * Returns false on any failure. Normally rule 7 forbids collapsing "couldn't
 * load" into "nothing" — but this is a nav entry for an OPTIONAL surface, and a
 * shell that 500s because a probe hiccuped takes the whole app down.
 */
export async function galleryNavVisible(): Promise<boolean> {
  if (!galleryEnabled()) return false;
  try {
    const rows = await db
      .select({ one: sql`1` })
      .from(publishedImage)
      .where(imageLive())
      .limit(1)
      .offset(GALLERY_NAV_MIN_IMAGES - 1);
    return rows.length > 0;
  } catch {
    return false;
  }
}
