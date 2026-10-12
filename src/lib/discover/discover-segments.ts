// Gender-targeted Discover shelves. Each segment ranks public characters by how
// many *distinct* users of a given gender have chatted with them — surfacing
// "what people like you actually talk to" rather than raw popularity. The same
// usage_event ⋈ user join the admin analytics use (see admin-analytics.ts), but
// read by the public home page.
//
// A segment shows as a personalized ROW only to a matching viewer (a woman sees
// "Loved by the girls"); everyone else can still reach the same set through the
// synthetic filter chip in the catalog grid. Ranked ids are catalog PUBLIC ids,
// counted across every published version of the character (discover-usage.ts).

import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import {
  DISCOVER_PRIVACY_MIN_USERS,
  DISCOVER_REVALIDATE_SEC,
  DISCOVER_SHELF_SIZE,
} from "@/lib/discover/discover-constants";
import { persistRanking, rankedScores, segmentRankingKind } from "@/lib/discover/discover-ranking-store";
import {
  GROUP_BY_CHARACTER,
  USAGE_BY_CHARACTER,
  shelfFallback,
  type CharacterUsageRow,
} from "@/lib/discover/discover-usage";

export interface DiscoverSegment {
  /** The user.gender value that both powers AND is shown this shelf. */
  gender: string;
  /** Shelf heading + the synthetic filter-chip label. */
  title: string;
  /** Emoji glyph for the row + suggestion chip. */
  icon: string;
}

// nonbinary stands in as the trans segment — the platform has no dedicated
// trans gender value, and self-identified nonbinary is the closest signal we
// collect. Order here is the display order of the filter chips.
export const DISCOVER_SEGMENTS: DiscoverSegment[] = [
  { gender: "female", title: "Loved by the girls", icon: "💕" },
  { gender: "nonbinary", title: "Love Trans Baddies", icon: "❤️‍🔥" },
];


/** Public character ids most chatted-with by users of `gender`, most-popular
 *  first. Ranked by distinct same-gender users (not message volume) so one
 *  heavy user can't dominate. Returns [] for an empty/absent segment; throws on a DB
 *  error (the cached getter falls back via `shelfFallback`). */
export async function querySegment(gender: string): Promise<string[]> {
  const { rows } = await db.execute<CharacterUsageRow>(
    sql`SELECT c.public_id AS public_id,
               count(DISTINCT ue.user_id) AS users
        ${USAGE_BY_CHARACTER}
          JOIN "user" u ON u.id = ue.user_id
         WHERE u.gender = ${gender}
           AND ue.card_id IS NOT NULL
           AND ue.card_id <> ''
        ${GROUP_BY_CHARACTER}
        HAVING count(DISTINCT ue.user_id) >= ${DISCOVER_PRIVACY_MIN_USERS}
         ORDER BY users DESC, c.public_id ASC
         LIMIT ${DISCOVER_SHELF_SIZE}`
  );
  return rows.map((r) => String(r.public_id));
}

/** Cached per-gender ranking — also materialised for the search query's
 *  segment chips (discover-ranking-store.ts). */
function getSegmentRanking(gender: string): Promise<string[]> {
  return unstable_cache(
    () =>
      querySegment(gender)
        .then(async (ids) => {
          await persistRanking(segmentRankingKind(gender), rankedScores(ids));
          return ids;
        })
        .catch((err: unknown) => shelfFallback("segment", err, [])),
    ["discover-segment", gender],
    { revalidate: DISCOVER_REVALIDATE_SEC }
  )();
}

/** Ranked character ids for every segment, keyed by gender. */
export async function getAllSegmentRankings(): Promise<Record<string, string[]>> {
  const entries = await Promise.all(
    DISCOVER_SEGMENTS.map(
      async (s) => [s.gender, await getSegmentRanking(s.gender)] as const
    )
  );
  return Object.fromEntries(entries);
}
