/**
 * The GLOBAL image gallery — `/i` (community §7, Epic F, retention
 * wireframe §1).
 *
 * Two things live here, because they are the same decision seen from two sides:
 * what the surface SHOWS, and whether the surface is offered at all.
 *
 * **What it shows.** Every live publication, platform-wide, under six rankings
 * (Trending / New / Most loved / Most viewed / Most chatted / Most commented).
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

import { isNull, sql, type SQL } from "drizzle-orm";
import { db, publishedImage } from "@/db/index";
import { numEnv, truthyEnv } from "@/lib/env-flags";
import { liveOnly as imageLive } from "@/lib/community/published-images";
import { imagePath, imageTilePath, imageViewPath } from "@/lib/images/urls";
import { MS_PER_DAY, displayNowMs } from "@/lib/now";
import type { GallerySort } from "@/lib/community/types";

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

/** The Trending window: an image trends on the reactions it earned in the last
 *  7 days (ties broken by recency, so a quiet week degrades to New, not to
 *  arbitrary order). `reaction.at` is epoch ms, so the cutoff binds as JS ms. */
export const TRENDING_WINDOW_MS = 7 * MS_PER_DAY;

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
  /** The character whose page this image also appears on. */
  characterPublicId: string;
  /** `/img/<hash>` — the route's published branch (public, cacheable). */
  url: string;
  /** `/img/<hash>?tile=1` — the WebP tile the masonry renders (`lib/images/derivatives.ts`). */
  tileUrl: string;
  /** `/img/<hash>?view=1` — the 1200 px WebP the lightbox opens (same module). */
  viewUrl: string;
  explicit: boolean;
  publishedAt: number;
  /**
   * The RANKING reaction count for the sort that produced the tile — all-time
   * under `top`, windowed under `trending`, 0 under the other sorts (their
   * queries never join the aggregate). Only the tag page's passive tile still
   * renders it as the ♥ overlay (it always sorts `top`, so it always gets the
   * all-time total); `/i` tiles display `readReactionsForTargets` state
   * through the quick-react bar instead.
   */
  reactionCount: number;
  /**
   * The REAL decoded pixel dims (`generated_image.params`, written by
   * `withDecodedDims`) — so a tile reserves its box before the bytes arrive
   * instead of the masonry reflowing as each image lands. `null` only if the
   * provenance row is gone (the image then renders unreserved, as before).
   */
  width: number | null;
  height: number | null;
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
  width: string | number | null;
  height: string | number | null;
};

/**
 * The feed. ONE query per sort — the joins and ORDER BY vary, and each sort
 * joins ONLY the aggregate its ranking needs (so New never pays for a count it
 * does not order by):
 *
 *  - **New** walks `published_image_live_recent_idx` backwards — an index scan
 *    that stops at the cap.
 *  - **Most loved** (wire value `top`) joins the all-time reaction totals. The
 *    aggregate is a leading-column match on the `reaction` PK
 *    (`target_kind, target_id, …`) — the same shape Discover's "Most loved" has
 *    used since 5a.
 *  - **Trending** is the same reaction aggregate windowed to the last
 *    `TRENDING_WINDOW_MS` (`reaction.at` is epoch ms, so the cutoff is a JS
 *    bind, not `now()`).
 *  - **Most viewed** orders by `pi.view_count` — the §4 counter `views.ts`
 *    increments on lightbox renders.
 *  - **Most chatted** orders by `pc.chat_started_count` on the
 *    already-joined catalog row — zero extra joins.
 *    ponytail: that is the stampable /start counter, not the k-anon
 *    distinct-user aggregate Discover ranks with — gameable by self-starts;
 *    switch to the popularity rollup if that ever matters.
 *  - **Most commented** joins a live-comment count (leading-column match on
 *    `comment_target_idx`, `removed_at IS NULL` inlined — a removed comment
 *    stops counting immediately).
 *
 * Every ranking ties-break by recency, so a wall of zero-count images is still
 * ordered like New instead of arbitrarily.
 *
 * EXPLAINed at 200k rows (rule 14), all index-scan verdicts: New stops at the
 * cap (0.06 ms); loved ~30 ms (100k live); trending walks the same reaction-PK
 * slice with the `at` filter applied post-scan (0.04 ms aggregate); commented
 * is a leading-column match on `comment_target_idx` (0.14 ms aggregate); viewed
 * top-N heapsorts the live set (~35 ms) and chatted the live catalog (~23 ms),
 * because no index can order by a count that lives in another table or an
 * unindexed column. That is the honest cost of a real
 * ranking and it is fine for a browse page — deliberately NOT cached, so a
 * publisher sees their image the moment they publish it.
 * ponytail: if a counted sort ever gets slow, denormalize the count onto
 * `published_image` (each write path is one function) rather than caching,
 * which would cost New its immediacy for a problem New does not have.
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

/** A pixel dimension from jsonb text — positive int or null (rule 4 at the boundary). */
function dim(v: string | number | null): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function queryGallery(
  sort: GallerySort,
  limit: number,
  characterPublicIds: string[] | null,
): Promise<GalleryTile[]> {
  // Exhaustive by construction: a new GallerySort member is a compile error
  // here (rule 1's guarantee, in Record form).
  const orders: Record<GallerySort, SQL> = {
    trending: sql`COALESCE(r.n, 0) DESC, pi.published_at DESC`,
    new: sql`pi.published_at DESC`,
    top: sql`COALESCE(r.n, 0) DESC, pi.published_at DESC`,
    viewed: sql`pi.view_count DESC, pi.published_at DESC`,
    chatted: sql`pc.chat_started_count DESC, pi.published_at DESC`,
    commented: sql`COALESCE(cm.n, 0) DESC, pi.published_at DESC`,
  };
  const order = orders[sort];

  // Join only what the ORDER BY reads. `reactions` in the SELECT is the RANKING
  // count (all-time under `top`, windowed under `trending`, 0 elsewhere) — the
  // gallery page's per-tile reaction display reads `readReactionsForTargets`,
  // not this column; only the tag page's passive tile still renders it (and it
  // always sorts `top`, so it always gets the all-time total).
  const needsReactions = sort === "top" || sort === "trending";
  const reactionWindow =
    sort === "trending" ? sql` AND at >= ${displayNowMs() - TRENDING_WINDOW_MS}` : sql``;
  const reactionJoin = needsReactions
    ? sql`
      LEFT JOIN (
        SELECT target_id, count(*) AS n
          FROM reaction
         WHERE target_kind = 'image'${reactionWindow}
         GROUP BY target_id
      ) r ON r.target_id = pi.public_id`
    : sql``;
  const commentJoin =
    sort === "commented"
      ? sql`
      LEFT JOIN (
        SELECT target_id, count(*) AS n
          FROM comment
         WHERE target_kind = 'image'
           AND removed_at IS NULL
         GROUP BY target_id
      ) cm ON cm.target_id = pi.public_id`
      : sql``;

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
           ${needsReactions ? sql`COALESCE(r.n, 0)` : sql`0`} AS reactions,
           (gi.params->>'width')::int  AS width,
           (gi.params->>'height')::int AS height
      FROM published_image pi
      -- Tile dims for layout reservation — a PK lookup per tile, LEFT so a
      -- missing provenance row degrades to an unreserved tile, not a lost image.
      LEFT JOIN generated_image gi ON gi.id = pi.source_image_id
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
             AND pc.removed_at IS NULL${reactionJoin}${commentJoin}
     WHERE pi.removed_at IS NULL${scope}
     ORDER BY ${order}
     LIMIT ${limit}
  `);

  return rows.map((r) => ({
    publicId: String(r.public_id),
    characterPublicId: String(r.character_public_id),
    url: imagePath(String(r.hash)),
    tileUrl: imageTilePath(String(r.hash)),
    viewUrl: imageViewPath(String(r.hash)),
    explicit: Boolean(r.explicit),
    publishedAt: Number(r.published_at),
    reactionCount: Number(r.reactions),
    width: dim(r.width),
    height: dim(r.height),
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
