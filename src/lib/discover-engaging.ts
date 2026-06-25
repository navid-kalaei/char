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
// segments rely on. character_id equals the public card id (clone keeps the
// source id), so the ranked ids map straight onto the catalog (see
// (public)/page.tsx).

import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { db } from "../db/index";

// Depth is only meaningful once a handful of distinct people have actually
// chatted — this floor keeps a single heavy user from spiking a character onto
// the shelf, and matches the privacy floor the gender segments use.
const MIN_USERS = 3;
// How many ranked ids to keep — feeds the capped row.
const ENGAGING_CAP = 40;

interface EngagingRow {
  character_id: string;
  messages: number;
  users: number;
}

/** Public character ids ranked by engagement depth (messages per distinct
 *  user), deepest first. Returns [] when there's nothing to rank, and swallows
 *  a missing usage_event table (fresh DB, no inference yet) — the shelf is a
 *  nice-to-have, never a reason to 500 the home page. */
async function queryEngaging(): Promise<string[]> {
  try {
    const { rows } = await db.execute(
      sql`SELECT ue.character_id AS character_id,
                 count(*) AS messages,
                 count(DISTINCT ue.user_id) AS users
            FROM usage_event ue
           WHERE ue.kind = 'chat'
             AND ue.character_id IS NOT NULL
             AND ue.character_id <> ''
           GROUP BY ue.character_id
          HAVING count(DISTINCT ue.user_id) >= ${MIN_USERS}`
    );

    const scored = rows.map((r) => {
      const messages = Number(r.messages);
      const users = Number(r.users);
      // Depth: average messages exchanged per person who chats with them.
      const score = users > 0 ? messages / users : 0;
      return { id: String(r.character_id), score, users };
    });

    // Deepest first; among similar depth the more widely-chatted wins; id keeps
    // the order stable (and deterministic for the cache) on a full tie.
    scored.sort(
      (a, b) => b.score - a.score || b.users - a.users || a.id.localeCompare(b.id)
    );
    return scored.slice(0, ENGAGING_CAP).map((s) => s.id);
  } catch {
    return [];
  }
}

/** Cached engaging ranking (5-min revalidate, matching the public library, the
 *  gender segments, and Trending). */
export function getEngagingRanking(): Promise<string[]> {
  return unstable_cache(queryEngaging, ["discover-engaging"], {
    revalidate: 300,
  })();
}
