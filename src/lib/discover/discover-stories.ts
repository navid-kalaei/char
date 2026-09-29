// Published-story counts per character — the "N stories" badge on a Discover
// card and the "Has stories" chip. The `discover-reactions.ts` shape: one
// un-parameterised GROUP BY over the live set (index-only via
// `published_chat_character_idx`, which is partial on `removed_at IS NULL`),
// cached on the shared Discover window. Published chats are already-public
// content the `/c/[id]` page counts openly, so unlike the usage rankings there
// is no k-anonymity floor here — the honest number is the right number.

import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { shelfFallback } from "@/lib/discover/discover-usage";
import { DISCOVER_REVALIDATE_SEC } from "@/lib/discover/discover-constants";

// `n` is a Postgres count (bigint) — node-postgres hands those back as STRINGS,
// so it is typed as such and coerced at the boundary below.
type StoryCountRow = { character_public_id: string; n: string };

/** Map of catalog public id -> live published-story count. Throws on a DB
 *  error; the cached getter falls back to {} via `shelfFallback` — a missing
 *  badge is fine, a 500 on the home page is not. */
export async function queryCharacterStoryCounts(): Promise<Record<string, number>> {
  const { rows } = await db.execute<StoryCountRow>(
    sql`SELECT character_public_id, count(*) AS n
          FROM published_chat
         WHERE removed_at IS NULL
         GROUP BY character_public_id`,
  );
  const map: Record<string, number> = {};
  for (const r of rows) map[String(r.character_public_id)] = Number(r.n);
  return map;
}

/** Cached story-count map (the shared Discover window, so no surface can drift
 *  onto a different staleness than the catalog it decorates). */
export function getCharacterStoryCountMap(): Promise<Record<string, number>> {
  return unstable_cache(
    () => queryCharacterStoryCounts().catch((err: unknown) => shelfFallback("stories", err, {})),
    ["discover-stories"],
    { revalidate: DISCOVER_REVALIDATE_SEC }
  )();
}
