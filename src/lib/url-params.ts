/**
 * The ONE query-string serializer (UI URL scheme §11.15 / §8.10).
 *
 * Five near-duplicates used to feed the platform's URLs — `buildSearchParams`
 * here, `qs()` in the analytics UI, `filterHref()`/`href()` in the two
 * moderation pages, and an inline one in `comments.tsx`. They disagreed about
 * empty values, about defaults, and about what happens when the base path
 * already carries a query, which is exactly how `/c/<id>?img=…`'s comment-sort
 * links ended up with a hand-rolled `?`-vs-`&` ternary.
 *
 * Pure + dependency-free, so pages, client components, canonical redirects and
 * node tests all share it.
 */

/** One serializable filter param: its URL key + the value that means "omit". */
export interface ParamSpec {
  key: string;
  /** Omit the param when its value equals this. Omit the field entirely to always emit. */
  default?: string | number | boolean;
  /** Map a non-omitted value to its string form (default: String(v)). */
  serialize?: (v: unknown) => string;
}

/**
 * Build a query string from a param spec, dropping empty/false values and any
 * value equal to its declared default. Pure + deterministic — node-tested.
 */
export function buildSearchParams(
  specs: readonly ParamSpec[],
  values: Record<string, unknown>,
): string {
  const params = new URLSearchParams();
  for (const { key, default: def, serialize } of specs) {
    const v = values[key];
    if (v == null || v === "" || v === false) continue;
    if (def !== undefined && v === def) continue;
    params.set(key, serialize ? serialize(v) : String(v));
  }
  return params.toString();
}

/** What a Next page receives in `searchParams`. */
export type RawSearchParams = Record<string, string | string[] | undefined>;

/** The first value of a possibly-repeated param — Next hands `?a=1&a=2` as an array. */
export function firstValue(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/**
 * A page's ENTIRE incoming query, re-serialized as a `?…` suffix (or `""`).
 *
 * §11.9's canonicalization policy in one function: a canonical 308 carries
 * everything, rather than each page hand-listing the params it remembers to
 * keep (which is how `/t/Sci-Fi?show=images` used to land on `/t/sci-fi` reset
 * to "all", and `/p`'s slug redirect used to drop `?t=`).
 */
export function queryString(sp: RawSearchParams): string {
  const params = new URLSearchParams();
  for (const [key, raw] of Object.entries(sp)) {
    for (const v of Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]) {
      params.append(key, v);
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

/**
 * Set (or, with `null`, drop) ONE query param on a path that may already carry
 * a query and/or a `#fragment`, keeping everything else. This is what the
 * filter-chip and sort-switch links across the platform are built from.
 */
export function withParam(path: string, key: string, value: string | null): string {
  const hashAt = path.indexOf("#");
  const hash = hashAt === -1 ? "" : path.slice(hashAt);
  const bare = hashAt === -1 ? path : path.slice(0, hashAt);
  const queryAt = bare.indexOf("?");
  const base = queryAt === -1 ? bare : bare.slice(0, queryAt);
  const params = new URLSearchParams(queryAt === -1 ? "" : bare.slice(queryAt + 1));
  if (value === null || value === "") params.delete(key);
  else params.set(key, value);
  const qs = params.toString();
  return `${base}${qs ? `?${qs}` : ""}${hash}`;
}
