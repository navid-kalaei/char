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
// rely on. Ranked ids are catalog PUBLIC ids, counted across every published
// version of the character (see discover-usage.ts).

import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { displayNowMs } from "@/lib/now";
import { USAGE_KIND_CHAT } from "@/lib/billing/usage-log";
import { DISCOVER_REVALIDATE_SEC, DISCOVER_SHELF_SIZE } from "@/lib/discover/discover-constants";
import { RANKING_TRENDING, persistRanking, rankedScores } from "@/lib/discover/discover-ranking-store";
import {
  GROUP_BY_CHARACTER,
  USAGE_BY_CHARACTER,
  shelfFallback,
  type CharacterUsageRow,
} from "@/lib/discover/discover-usage";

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
// The whole lookback, summed HERE: `${A} + ${B}` in the SQL sends two untyped
// parameters, and Postgres rejects `unknown + unknown` — which failed this
// query on every run from 2026-06-24 until VT-119.
const WINDOW_DAYS = RECENT_DAYS + BASELINE_DAYS;

// Raw-SQL row shape. The two user counts are Postgres counts (bigint) —
// node-postgres hands those back as STRINGS, so they are typed as such and
// coerced at the boundary below.
type TrendRow = CharacterUsageRow & {
  recent_users: string;
  prior_users: string;
};

/** Public character ids ranked by recent engagement acceleration, hottest
 *  first. Returns [] for an empty window; throws on a DB error (the cached
 *  getter below owns the fail-soft, via `shelfFallback`). */
export async function queryTrending(): Promise<string[]> {
  // The DISPLAY clock, bound (lib/now.ts): the shelf only ranks what renders.
  // Read INSIDE the cached function, never in the cache key, so the key stays
  // stable; a pinned CHAR_FAKE_NOW makes the cached value stable too.
  const now = sql`${new Date(displayNowMs()).toISOString()}::timestamptz`;
  const { rows } = await db.execute<TrendRow>(
    sql`SELECT c.public_id AS public_id,
               count(DISTINCT ue.user_id) FILTER (
                 WHERE ue.created_at >= ${now} - make_interval(days => ${RECENT_DAYS}::int)
               ) AS recent_users,
               count(DISTINCT ue.user_id) FILTER (
                 WHERE ue.created_at <  ${now} - make_interval(days => ${RECENT_DAYS}::int)
                   AND ue.created_at >= ${now} - make_interval(days => ${WINDOW_DAYS}::int)
               ) AS prior_users
        ${USAGE_BY_CHARACTER}
         WHERE ue.kind = ${USAGE_KIND_CHAT}
           AND ue.completion_tokens > 0
           AND ue.card_id IS NOT NULL
           AND ue.card_id <> ''
           AND ue.created_at >= ${now} - make_interval(days => ${WINDOW_DAYS}::int)
        ${GROUP_BY_CHARACTER}
        HAVING count(DISTINCT ue.user_id) FILTER (
                 WHERE ue.created_at >= ${now} - make_interval(days => ${RECENT_DAYS}::int)
               ) >= ${MIN_RECENT_USERS}`
  );

  const scored = rows.map((r) => {
    const recent = Number(r.recent_users);
    const prior = Number(r.prior_users);
    const recentRate = recent / RECENT_DAYS;
    const priorRate = prior / BASELINE_DAYS;
    // Acceleration: recent pace relative to baseline pace. >1 means rising.
    const score = (recentRate + SMOOTHING) / (priorRate + SMOOTHING);
    return { id: String(r.public_id), score, recent };
  });

  // Hottest first; among similar acceleration the more active wins; id keeps
  // the order stable (and deterministic for the cache) on a full tie.
  scored.sort(
    (a, b) => b.score - a.score || b.recent - a.recent || a.id.localeCompare(b.id)
  );
  return scored.slice(0, DISCOVER_SHELF_SIZE).map((s) => s.id);
}

/** Cached trending ranking — also materialised for the search query's
 *  "Recommended" ORDER BY and the Trending chip (discover-ranking-store.ts). */
export function getTrendingRanking(): Promise<string[]> {
  return unstable_cache(
    () =>
      queryTrending()
        .then(async (ids) => {
          await persistRanking(RANKING_TRENDING, rankedScores(ids));
          return ids;
        })
        .catch((err: unknown) => shelfFallback("trending", err, [])),
    ["discover-trending"],
    { revalidate: DISCOVER_REVALIDATE_SEC }
  )();
}
