/**
 * Free-text search plumbing shared by every list that has a search box — the
 * `/chats` client filter and the `/s` server query — so "what counts as a
 * match" is one definition, not a per-page synonym.
 *
 * The model is the one every search box has taught people: split on spaces,
 * and a row matches when EVERY word appears somewhere in it, in any order
 * ("dragon tavern" finds a story titled "The tavern's dragon"). Case-insensitive.
 * Pure and client-safe.
 */

/** How long a search box waits after the last keystroke before it queries. */
export const SEARCH_DEBOUNCE_MS = 300;

/** Words beyond this are ignored — a pasted paragraph must not become 40 ILIKEs. */
export const SEARCH_MAX_TERMS = 6;
/** The query is clipped here, at the boundary, before it reaches SQL or the URL. */
export const SEARCH_MAX_QUERY_LEN = 80;

/** Trim, collapse whitespace, clip. `""` means "no search". */
export function normalizeQuery(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim().slice(0, SEARCH_MAX_QUERY_LEN).trim();
}

/** The lower-cased, de-duplicated words of a query, capped at SEARCH_MAX_TERMS. */
export function searchTerms(raw: string | null | undefined): string[] {
  const words = normalizeQuery(raw).toLowerCase().split(" ").filter(Boolean);
  return [...new Set(words)].slice(0, SEARCH_MAX_TERMS);
}

/** True when every term occurs in `haystack` (already lower-cased by the caller
 *  once per row, not once per term). No terms → everything matches. */
export function matchesAllTerms(haystack: string, terms: readonly string[]): boolean {
  return terms.every((t) => haystack.includes(t));
}

/**
 * Escape a term for a SQL `LIKE`/`ILIKE` pattern. A user typing `100%` or
 * `snake_case` means those characters literally; unescaped, `%` matches
 * everything and `_` any character. Postgres' default escape character is the
 * backslash, so backslash itself is escaped first.
 */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}
