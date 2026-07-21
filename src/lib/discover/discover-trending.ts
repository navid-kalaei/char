// The "Trending now" shelf. Trending is engagement *velocity*, not raw
// popularity: a character earns the row by accelerating — drawing more distinct
// users in the last few days than its own recent baseline would predict — so a
// genuine riser surfaces above an evergreen favourite that merely keeps its
// steady traffic. Reads the same usage_event table the gender segments and the
// admin analytics use (see discover-segments.ts), but ranks globally and is
// shown to every viewer.
//
// Ranked by DISTINCT users per window (never message volume), so one heavy user
// can't manufacture a trend — the same anti-gaming + privacy floor the segments
// rely on. character_id equals the public card id (clone keeps the source id),
// so the ranked ids map straight onto the catalog (see (public)/page.tsx).

import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { USAGE_KIND_CHAT } from "@/lib/billing/usage-log";
import { DISCOVER_REVALIDATE_SEC, DISCOVER_SHELF_SIZE } from "@/lib/discover/discover-constants";

// The "now" window vs the prior window it is measured against. A character is
// trending when its recent per-day pace outruns its baseline per-day pace.
const RECENT_DAYS = 3;
const BASELINE_DAYS = 14;
// A trend is more than one person — also the noise floor that keeps a single
// curious user from spiking a character onto the shelf.
const MIN_RECENT_USERS = 2;
// Damps ratio blow-ups when the baseline is ~0 (a brand-new character with a
// couple of users shouldn't score infinitely above a busy one). Tuned in
// per-day-rate units, the same units recentRate/priorRate are expressed in.
const SMOOTHING = 0.5;

// Raw-SQL row shape. The two user counts are Postgres counts (bigint) —
// node-postgres hands those back as STRINGS, so they are typed as such and
// coerced at the boundary below.
type TrendRow = {
  character_id: string;
  recent_users: string;
  prior_users: string;
};

/** Public character ids ranked by recent engagement acceleration, hottest
 *  first. Returns [] for an empty window, and swallows a missing usage_event
 *  table (fresh DB, no inference yet) — the shelf is a nice-to-have, never a
 *  reason to 500 the home page. */
async function queryTrending(): Promise<string[]> {
  try {
    const { rows } = await db.execute<TrendRow>(
      sql`SELECT ue.character_id AS character_id,
                 count(DISTINCT ue.user_id) FILTER (
                   WHERE ue.created_at >= now() - make_interval(days => ${RECENT_DAYS}::int)
                 ) AS recent_users,
                 count(DISTINCT ue.user_id) FILTER (
                   WHERE ue.created_at <  now() - make_interval(days => ${RECENT_DAYS}::int)
                     AND ue.created_at >= now() - make_interval(days => (${RECENT_DAYS} + ${BASELINE_DAYS})::int)
                 ) AS prior_users
            FROM usage_event ue
           WHERE ue.kind = ${USAGE_KIND_CHAT}
             AND ue.character_id IS NOT NULL
             AND ue.character_id <> ''
             AND ue.created_at >= now() - make_interval(days => (${RECENT_DAYS} + ${BASELINE_DAYS})::int)
           GROUP BY ue.character_id
          HAVING count(DISTINCT ue.user_id) FILTER (
                   WHERE ue.created_at >= now() - make_interval(days => ${RECENT_DAYS}::int)
                 ) >= ${MIN_RECENT_USERS}`
    );

    const scored = rows.map((r) => {
      const recent = Number(r.recent_users);
      const prior = Number(r.prior_users);
      const recentRate = recent / RECENT_DAYS;
      const priorRate = prior / BASELINE_DAYS;
      // Acceleration: recent pace relative to baseline pace. >1 means rising.
      const score = (recentRate + SMOOTHING) / (priorRate + SMOOTHING);
      return { id: String(r.character_id), score, recent };
    });

    // Hottest first; among similar acceleration the more active wins; id keeps
    // the order stable (and deterministic for the cache) on a full tie.
    scored.sort(
      (a, b) => b.score - a.score || b.recent - a.recent || a.id.localeCompare(b.id)
    );
    return scored.slice(0, DISCOVER_SHELF_SIZE).map((s) => s.id);
  } catch {
    return [];
  }
}

/** Cached trending ranking. */
export function getTrendingRanking(): Promise<string[]> {
  return unstable_cache(queryTrending, ["discover-trending"], {
    revalidate: DISCOVER_REVALIDATE_SEC,
  })();
}
