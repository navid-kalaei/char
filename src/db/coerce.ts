// Boundary coercers for raw-SQL rows.
//
// Queries that go through `db.execute(sql`…`)` return rows whose columns arrive
// as loose `unknown`: Postgres numerics come back as strings, timestamps as a
// Date or a string, counts as strings, etc. Historically each call site
// hand-cast these inline (`String(r.id)`, `Number(r.cost_usd)`, `Number(v ?? 0)`),
// so a column's coercion was scattered. These helpers put each coercion in one
// place at the DB boundary.
//
// Drizzle *query-builder* results (`db.select(...)`) are already typed via
// `$inferSelect` and do NOT need these — only raw `db.execute` rows do.

/** Non-null string column → string. Mirrors a bare `String(v)`. */
export const asStr = (v: unknown): string => String(v);

/** Nullable string column → string | null (preserves null/undefined). */
export const asStrOrNull = (v: unknown): string | null =>
  v == null ? null : String(v);

/** Non-null numeric column → number. Mirrors a bare `Number(v)`. */
export const asNum = (v: unknown): number => Number(v);

/** Nullable numeric column → number | null (preserves null/undefined). */
export const asNumOrNull = (v: unknown): number | null =>
  v == null ? null : Number(v);

/** Numeric column with a null-safe zero default (`Number(v ?? 0)`). Used by
 * aggregate queries where a `coalesce(...)` may still surface null/undefined. */
export const asNumOr0 = (v: unknown): number => Number(v ?? 0);

/** Boolean column → boolean. */
export const asBool = (v: unknown): boolean => Boolean(v);

/** Postgres timestamp → ISO string. Accepts a Date (node-postgres parses
 * timestamps to Date) or an already-stringified value. */
export const asIso = (v: unknown): string =>
  v instanceof Date ? v.toISOString() : String(v);
