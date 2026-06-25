// Gender-targeted Discover shelves. Each segment ranks public characters by how
// many *distinct* users of a given gender have chatted with them — surfacing
// "what people like you actually talk to" rather than raw popularity. The same
// usage_event ⋈ user join the admin analytics use (see admin-analytics.ts), but
// read by the public home page.
//
// A segment shows as a personalized ROW only to a matching viewer (a woman sees
// "Loved by the girls"); everyone else can still reach the same set through the
// synthetic filter chip in the catalog grid. character_id in usage_event is the
// cloned-from-public id, which equals the public card id (clone keeps the source
// id — see (public)/page.tsx), so the ranked ids map straight onto the catalog.

import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { db } from "../db/index";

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

// Minimum distinct same-gender users a character needs before it earns a spot
// on that gender's shelf. Doubles as a quality floor (a shared pattern, not one
// person's habit) and a privacy floor (no individual's behavior is exposed).
const MIN_USERS = 3;
// How many ranked ids to keep per segment — feeds both the capped row and the
// (uncapped) synthetic filter membership.
const SEGMENT_CAP = 40;

/** Public character ids most chatted-with by users of `gender`, most-popular
 *  first. Ranked by distinct same-gender users (not message volume) so one
 *  heavy user can't dominate. Returns [] for an empty/absent segment, and
 *  swallows a missing usage_event table (fresh DB, no inference yet). */
async function querySegment(gender: string): Promise<string[]> {
  try {
    const { rows } = await db.execute<{ character_id: string }>(
      sql`SELECT ue.character_id AS character_id,
                 count(DISTINCT ue.user_id) AS users
            FROM usage_event ue
            JOIN "user" u ON u.id = ue.user_id
           WHERE u.gender = ${gender}
             AND ue.character_id IS NOT NULL
             AND ue.character_id <> ''
           GROUP BY ue.character_id
          HAVING count(DISTINCT ue.user_id) >= ${MIN_USERS}
           ORDER BY users DESC, ue.character_id ASC
           LIMIT ${SEGMENT_CAP}`
    );
    return rows.map((r) => String(r.character_id));
  } catch {
    // Best-effort: a segment shelf is a nice-to-have, never a reason to 500 the
    // home page (e.g. usage_event not created yet on a brand-new instance).
    return [];
  }
}

/** Cached per-gender ranking (5-min revalidate, matching the public library). */
function getSegmentRanking(gender: string): Promise<string[]> {
  return unstable_cache(() => querySegment(gender), ["discover-segment", gender], {
    revalidate: 300,
  })();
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
