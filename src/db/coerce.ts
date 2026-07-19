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

/** `array_agg` over a text column → string[]. The aggregate can surface null
 * elements (and a non-array on a shape drift) — keep only real strings instead
 * of `as string[]`-casting past the possibility. */
export const asStrArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** Postgres timestamp → ISO string. Accepts a Date (node-postgres parses
 * timestamps to Date) or an already-stringified value. */
export const asIso = (v: unknown): string =>
  v instanceof Date ? v.toISOString() : String(v);

/**
 * Coerce a money/count aggregate to a finite number, THROWING on a missing or
 * non-numeric value. Headline figures from raw-SQL aggregates (FILTER / SUM /
 * window) have asserted, not compiler-checked, row types — so a renamed or
 * dropped column would otherwise read back as undefined → NaN → a silent 0 on a
 * money dashboard. This turns that drift into a loud failure; `field` names the
 * column in the error.
 */
export const reqNum = (v: unknown, field: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n)) {
    throw new Error(`aggregate "${field}" is not a finite number (${String(v)})`);
  }
  return n;
};
