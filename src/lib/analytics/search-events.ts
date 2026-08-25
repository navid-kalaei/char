// Discover-search capture contract — the ONE declaration (fragility rules 5/11)
// shared by the client emitter (use-discover-filters), the server sink
// (analytics-events.ts), and the smoke suite. Pure (no db/server imports) so
// the client bundle can import it.
//
// Storage design (owner call 2026-08-25): search terms are user-typed and
// high-volume, so Postgres stores a DAILY ROLLUP (search_term_daily: one row
// per distinct term per day, atomically incremented), never raw per-search
// rows — O(distinct terms/day), not O(searches). PostHog receives the raw
// event stream for ad-hoc slicing. This event is the deliberate, documented
// exception to "props are metadata only": the term IS the datum, captured
// from the public Discover search box only — never from chat/persona/prompt
// inputs.

export const DISCOVER_SEARCH_EVENT = "discover_searched";

/** How long a query must sit unchanged before it counts as "a search" —
 *  emitting per keystroke would 10× the volume and record prefixes, not terms. */
export const SEARCH_SETTLE_MS = 1_500;

/** Longest term the rollup stores; longer input is truncated, not dropped. */
export const SEARCH_TERM_MAX_CHARS = 120;

/**
 * Canonical form for the rollup key: lowercased, whitespace-collapsed, capped.
 * Returns null for terms too short to mean anything (single characters are
 * typing noise, not searches). The SERVER applies this — the client sends the
 * raw term and PostHog keeps it verbatim.
 */
export function normalizeSearchTerm(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const term = raw.trim().toLowerCase().replace(/\s+/g, " ").slice(0, SEARCH_TERM_MAX_CHARS);
  return term.length >= 2 ? term : null;
}
