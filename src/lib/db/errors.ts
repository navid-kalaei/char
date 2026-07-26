/**
 * Postgres error classification — ONE copy, because two diverged and one was
 * wrong (fragility rule 3: single-source, import never copy).
 *
 * Drizzle wraps every driver error in a `DrizzleQueryError` whose `.cause` is the
 * real `pg` error, so a check that only looks at `err.code` silently never
 * matches. That is exactly what happened: the character store's local copy read
 * `err.code` directly, so a racing character edit surfaced as a 500 instead of the
 * intended `CharacterEditConflict`, while the memory-store copy (which walks the
 * cause chain) worked. Callers now share the walking version.
 */

// A wrapped error can nest more than once; five hops is far more than drizzle
// ever adds and bounds a pathological cause cycle.
const MAX_CAUSE_DEPTH = 5;

// This module IS the one sanctioned home for the literal; the lint rule that bans
// it everywhere else points every call site here.
/** The SQLSTATE for a unique-constraint violation. */
// eslint-disable-next-line no-restricted-syntax
const UNIQUE_VIOLATION = "23505";

/**
 * True when `err` is — or wraps — a Postgres unique violation. Use it to turn a
 * lost race on a UNIQUE index into a clean domain outcome ("taken", "conflict")
 * instead of a 500: the constraint IS the arbiter, so losing is expected.
 */
export function isUniqueViolation(err: unknown): boolean {
  for (let e = err, depth = 0; e && depth < MAX_CAUSE_DEPTH; e = (e as { cause?: unknown }).cause, depth++) {
    if ((e as { code?: unknown }).code === UNIQUE_VIOLATION) return true;
  }
  return false;
}
