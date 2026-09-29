// The ONE `usage_event` → published-character fan-in, shared by every
// usage-derived Discover ranking (popularity / trending / engaging / segments).
//
// WHY THIS EXISTS — the bug it fixes:
//
// `usage_event.card_id` holds the chat's PINNED CARD id (the immutable snapshot
// the turn composed against — see chat/prepare-chat-turn.ts), not the catalog's
// public id. Every ranking used to group by that column and the page then looked
// each ranking up by the catalog entry's CURRENT `card_id`. That was survivable
// while a character had exactly one snapshot forever.
//
// WHY THE CARD AND NOT THE LINEAGE. `usage_event` carries both, and only the
// card fans usage in correctly: a cloner chats the SAME shared snapshot under
// their OWN lineage, so a lineage-keyed join would count a published
// character's chats as just the publisher's. The lineage column exists for the
// other question — "which of MY characters is this?" — which the usage page's
// name map and the `?character=<ref>` filter ask.
//
// Community slice 5a gave characters VERSIONS: `published_character.card_id`
// now moves on every republish. So the moment a creator improved their
// character, Discover started reading a snapshot with no history — every
// existing chatter is still on the old card — and the character's popularity,
// trending, depth and segment membership all reset to zero. Publishing an update
// demoted you.
//
// The fix is to fan usage IN to the character through its version rows, so all
// of a character's snapshots count as one thing:
//
//     usage_event ⋈ published_character_version ⋈ published_character
//
// DONE IN SQL, NOT BY SUMMING PER-CARD COUNTS. Every one of these rankings
// counts `DISTINCT user_id` on purpose: it is the anti-gaming rule (one heavy
// user can't inflate a character) AND `DISCOVER_PRIVACY_MIN_USERS` is a
// k-anonymity floor applied to that number. Adding per-card counts together
// would double-count anyone who chatted two versions — letting a character clear
// the k=3 floor with two people who each tried two versions. That corrupts a
// privacy floor, not just a ranking. Grouping in SQL keeps DISTINCT exact.
//
// Rows whose card no longer belongs to a live published character (a private
// character, an unpublished one, a tombstoned one) drop out of the join, which
// is exactly right for a public browse surface.
//
// COST (measured, fragility rule 14 — 200k characters / 280k versions / 500k
// usage events): the aggregate seq-scans either way, because it is an all-time
// GROUP BY over every chat event; the two joins take it from ~647 ms to
// ~974 ms. Accepted rather than optimised: every caller sits behind
// `unstable_cache` at DISCOVER_REVALIDATE_SEC, so this runs about once every
// five minutes per replica, not per request. If that stops being true, the
// upgrade path is a materialized view refreshed on the same window — NOT
// dropping the join, which is the correctness fix.

import { sql } from "drizzle-orm";
import { reportError } from "@/lib/report-error";

/**
 * The FROM + JOIN chain every usage ranking starts from, exposing:
 *   • `ue` — the usage_event row (kind / created_at / user_id are the caller's)
 *   • `c.public_id` — the CHARACTER identity to group by
 *
 * The caller appends its own `WHERE` (kind, window, extra joins) and
 * `GROUP BY c.public_id`. Composed as a fragment rather than copied four times
 * (fragility rule 3): the join is the contract, and four hand-maintained copies
 * of it would drift the first time the tombstone predicate changed.
 */
export const USAGE_BY_CHARACTER = sql`
  FROM usage_event ue
  JOIN published_character_version v ON v.card_id = ue.card_id
  JOIN published_character c ON c.public_id = v.public_id
   AND c.archived_at IS NULL
   AND c.removed_at IS NULL
`;

/** What every ranking query groups by. */
export const GROUP_BY_CHARACTER = sql`GROUP BY c.public_id`;

/**
 * Raw-SQL row shape shared by the count-style rankings. `public_id` is the
 * catalog id (what the page keys on); the aggregates are Postgres counts
 * (bigint), which node-postgres hands back as STRINGS — typed as such and
 * coerced at each boundary.
 */
export type CharacterUsageRow = {
  public_id: string;
  // `db.execute<T>` constrains T to Record<string, unknown>; the index
  // signature is what lets each ranking extend this with its own aggregates.
  [column: string]: unknown;
};

/**
 * The ONE fail-soft for a Discover shelf's cached getter. A shelf is a
 * nice-to-have, never a reason to 500 the home page, so a failed ranking renders
 * as an empty shelf — but only a missing table (a fresh instance) is silent.
 * Anything else is a broken query and is REPORTED: a bare `catch { return []; }`
 * is how the Trending shelf failed on every run for three months unseen
 * (`unknown + unknown`, VT-119). The raw `query*` functions throw, so
 * `test:analytics` executes each one for real (fragility rule 15).
 */
export function shelfFallback<T>(shelf: string, err: unknown, empty: T): T {
  // drizzle wraps the driver error; the SQLSTATE lives on its `cause`.
  const cause = err instanceof Error ? err.cause : undefined;
  const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
  if (code !== "42P01") reportError(`discover.${shelf}`, err);
  return empty;
}
