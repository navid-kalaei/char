// Character reaction totals — the "Most loved" sort and chip, and the ♥ count on
// a Discover card. Reactions became a character-level signal in community slice
// 5a (§4: characters are a reaction target, keyed by the catalog public id).
//
// This is the platform's one PURELY human ranking signal: popularity, trending
// and depth are all inferred from usage, while a reaction is somebody actually
// choosing to say "this is good". It is also the only one that is version-stable
// for free — a reaction targets the CHARACTER's public id, so unlike the usage
// rankings (see discover-usage.ts) it needs no fan-in through the version table
// and cannot be reset by publishing an update.
//
// Counts only, never who (decision 17): this returns totals for ranking, and
// there is deliberately no "who reacted" query here to accidentally reach for.
// One reaction per emoji per user is enforced by the `reaction` PRIMARY KEY, so
// a raw COUNT(*) is already a distinct-user-ish number — no one can inflate a
// character by tapping the same heart twice.

import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { shelfFallback } from "@/lib/discover/discover-usage";
import { DISCOVER_REVALIDATE_SEC } from "@/lib/discover/discover-constants";

// `n` is a Postgres count (bigint) — node-postgres hands those back as STRINGS,
// so it is typed as such and coerced at the boundary below.
type ReactionRow = { target_id: string; n: string };

/** Map of catalog public id -> total reactions. Throws on a DB error;
 *  the cached getter falls back to {} via `shelfFallback`, the same posture as
 *  every other Discover ranking: a ranking degrading to its tie-break is fine,
 *  a 500 on the home page is not. */
export async function queryCharacterReactions(): Promise<Record<string, number>> {
  const { rows } = await db.execute<ReactionRow>(
    // Leading-column match on the `reaction` PK (target_kind, target_id, …),
    // so this is an index-only scan of just the character slice.
    sql`SELECT r.target_id AS target_id, count(*) AS n
          FROM reaction r
         WHERE r.target_kind = 'character'
         GROUP BY r.target_id`,
  );
  const map: Record<string, number> = {};
  for (const r of rows) map[String(r.target_id)] = Number(r.n);
  return map;
}

/** Cached reaction map (the shared Discover window, so no surface can drift
 *  onto a different staleness than the catalog it decorates). */
export function getCharacterReactionMap(): Promise<Record<string, number>> {
  return unstable_cache(
    () => queryCharacterReactions().catch((err: unknown) => shelfFallback("reactions", err, {})),
    ["discover-reactions"],
    { revalidate: DISCOVER_REVALIDATE_SEC }
  )();
}
