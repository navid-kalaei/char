// Global character popularity — the "Most popular" sort for the All-characters
// grid (see discover-browser.tsx). Popularity here is the trust signal: how
// many distinct people have ever chatted with a character (all-time), so a
// proven favourite floats to the top of the catalog. Distinct users (never
// message volume) keeps one heavy user from inflating a character — the same
// anti-gaming + privacy convention Trending and the segments use.
//
// Returns a MAP (id -> count), not a ranked array, so the client can sort the
// whole catalog by it — the same shape getCharacterActivityMap returns to feed
// the "Recently used" sort. Keyed by the catalog PUBLIC id and counted across
// every published version of the character (see discover-usage.ts).

import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { USAGE_KIND_CHAT } from "@/lib/billing/usage-log";
import { DISCOVER_REVALIDATE_SEC } from "@/lib/discover/discover-constants";
import { RANKING_POPULARITY, countScores, persistRanking } from "@/lib/discover/discover-ranking-store";
import {
  GROUP_BY_CHARACTER,
  USAGE_BY_CHARACTER,
  shelfFallback,
  type CharacterUsageRow,
} from "@/lib/discover/discover-usage";

// `users` is a Postgres count (bigint) — node-postgres hands those back as
// STRINGS, so it is typed as such and coerced at the boundary below.
type PopularityRow = CharacterUsageRow & { users: string };

/** Map of public character id -> distinct lifetime chatters, summed across all
 *  of the character's published versions. Returns {} when there's nothing to
 *  count; throws on a DB error. The cached getter falls back to {} via
 *  `shelfFallback`, so "Most popular" degrades to the alphabetical tie-break,
 *  never a 500. */
export async function queryPopularity(): Promise<Record<string, number>> {
  const { rows } = await db.execute<PopularityRow>(
    sql`SELECT c.public_id AS public_id,
               count(DISTINCT ue.user_id) AS users
        ${USAGE_BY_CHARACTER}
         WHERE ue.kind = ${USAGE_KIND_CHAT}
           AND ue.completion_tokens > 0
           AND ue.card_id IS NOT NULL
           AND ue.card_id <> ''
        ${GROUP_BY_CHARACTER}`
  );
  const map: Record<string, number> = {};
  for (const r of rows) map[String(r.public_id)] = Number(r.users);
  return map;
}

/** Cached popularity map. The computed map is also materialised for the
 *  search query's "Most popular" / "Recommended" ORDER BY (discover-ranking-store.ts). */
export function getCharacterPopularityMap(): Promise<Record<string, number>> {
  return unstable_cache(
    () =>
      queryPopularity()
        .then(async (map) => {
          await persistRanking(RANKING_POPULARITY, countScores(map));
          return map;
        })
        .catch((err: unknown) => shelfFallback("popularity", err, {})),
    ["discover-popularity"],
    { revalidate: DISCOVER_REVALIDATE_SEC }
  )();
}
