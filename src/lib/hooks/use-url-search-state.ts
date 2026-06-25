"use client";

// The genuinely-shared half of the two filterable tables (admin-users-table,
// usage-table). They do NOT share a sync *mechanism* — admin-users-table is
// URL-driven (router.push → server re-render) and usage-table is client-fetch-
// driven (feeds a query string into useApiQuery). What they DO share is:
//
//   1. buildSearchParams — declarative omit-on-default query-string serialization
//      (pure; node-tested). Per-spec defaults express both tables' rules: a
//      param with a `default` is omitted when equal to it (clean bookmarkable
//      URLs); a param with no `default` is always emitted (usage-table's page).
//   2. useDebouncedValue — the debounced free-text input both hand-rolled.

import { useEffect, useState } from "react";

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

/** Returns `value` delayed by `ms` — re-times on each change (trailing debounce). */
export function useDebouncedValue<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}
