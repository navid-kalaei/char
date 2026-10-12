// The "Where the hours go" shelf. This is engagement *depth*, not velocity
// (Trending) or raw reach (Most popular): a character earns the row by being
// the kind people sink long conversations into — the most messages exchanged
// per person who chats with them. It's the platform's differentiator made
// visible (immersive, sticky characters), and the deliberate opposite of
// Trending: an all-time, stable signal rather than a what's-hot-right-now one.
//
// Reads the same usage_event table as the gender segments and Trending (see
// discover-trending.ts), ranks globally, and is shown to every viewer.
//
// Scored by messages-per-distinct-user, with a distinct-user floor so one
// chatty user can't define "depth" — the same anti-gaming + privacy floor the
// segments rely on. Ranked ids are catalog PUBLIC ids, counted across every
// published version of the character (see discover-usage.ts).

import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { USAGE_KIND_CHAT } from "@/lib/billing/usage-log";
import {
  DISCOVER_PRIVACY_MIN_USERS,
  DISCOVER_REVALIDATE_SEC,
  DISCOVER_SHELF_SIZE,
} from "@/lib/discover/discover-constants";
import { RANKING_ENGAGING, persistRanking, rankedScores } from "@/lib/discover/discover-ranking-store";
import {
  GROUP_BY_CHARACTER,
  USAGE_BY_CHARACTER,
  shelfFallback,
  type CharacterUsageRow,
} from "@/lib/discover/discover-usage";

// Both aggregates are Postgres counts (bigint) — node-postgres hands those back
// as STRINGS, so they are typed as such and coerced at the boundary below.
type EngagingRow = CharacterUsageRow & {
  messages: string;
  users: string;
};

/** Public character ids ranked by engagement depth (messages per distinct
 *  user), deepest first. Returns [] when there's nothing to rank; throws on a DB
 *  error (the cached getter falls back via `shelfFallback`). */
export async function queryEngaging(): Promise<string[]> {
  const { rows } = await db.execute<EngagingRow>(
    sql`SELECT c.public_id AS public_id,
               count(*) AS messages,
               count(DISTINCT ue.user_id) AS users
        ${USAGE_BY_CHARACTER}
         WHERE ue.kind = ${USAGE_KIND_CHAT}
           AND ue.completion_tokens > 0
           AND ue.card_id IS NOT NULL
           AND ue.card_id <> ''
        ${GROUP_BY_CHARACTER}
        HAVING count(DISTINCT ue.user_id) >= ${DISCOVER_PRIVACY_MIN_USERS}`
  );

  const scored = rows.map((r) => {
    const messages = Number(r.messages);
    const users = Number(r.users);
    // Depth: average messages exchanged per person who chats with them.
    const score = users > 0 ? messages / users : 0;
    return { id: String(r.public_id), score, users };
  });

  // Deepest first; among similar depth the more widely-chatted wins; id keeps
  // the order stable (and deterministic for the cache) on a full tie.
  scored.sort(
    (a, b) => b.score - a.score || b.users - a.users || a.id.localeCompare(b.id)
  );
  return scored.slice(0, DISCOVER_SHELF_SIZE).map((s) => s.id);
}

/** Cached engaging ranking — also materialised for the search query's
 *  "Where the hours go" chip (discover-ranking-store.ts). */
export function getEngagingRanking(): Promise<string[]> {
  return unstable_cache(
    () =>
      queryEngaging()
        .then(async (ids) => {
          await persistRanking(RANKING_ENGAGING, rankedScores(ids));
          return ids;
        })
        .catch((err: unknown) => shelfFallback("engaging", err, [])),
    ["discover-engaging"],
    { revalidate: DISCOVER_REVALIDATE_SEC }
  )();
}
