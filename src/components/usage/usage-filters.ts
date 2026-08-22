import { buildSearchParams, firstValue, type RawSearchParams } from "@/lib/url-params";

/**
 * The usage log's filter state, as URL state (§11.12: "if the API call behind a
 * table takes filter params, the page URL carries the same filters").
 *
 * Both usage surfaces — `/settings/usage` and `/admin/usage` — used to keep
 * every filter in `useState` and feed it straight to the API, which made the
 * two most-linked-at views on the platform ("this user's spend last week")
 * unbookmarkable and unshareable, the exact opposite of `/admin`'s fully
 * URL-driven table (§8.5).
 *
 * A plain module (NOT "use client"): the server pages parse the incoming query
 * with it, the client table re-serializes with it, so one vocabulary and one
 * set of defaults. `since`/`until` rather than `from`/`to` — §11.7 gives `to`
 * to `/start` and `from` is retired.
 */

export type RangePreset = "all" | "24h" | "7d" | "30d" | "custom";

export const RANGE_PRESETS: { value: RangePreset; label: string }[] = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "all", label: "All" },
  { value: "custom", label: "Custom" },
];

const RANGE_VALUES: readonly string[] = RANGE_PRESETS.map((r) => r.value);

export interface UsageFilters {
  q: string;
  provider: string;
  model: string;
  /** Admin mode only — the account being inspected. */
  user: string;
  /** User mode only — a character's humane SHORT ref (§10 A2), never the lineage
   *  uuid. `queryUsage` resolves it to `usage_event.character_id` in a scalar
   *  subquery, so this is the same currency the URL shows. */
  character: string;
  /** User mode only — a chat's humane SHORT ref, resolved the same way. */
  chat: string;
  range: RangePreset;
  /** Inclusive start date (`YYYY-MM-DD`), only meaningful when range is "custom". */
  since: string;
  /** Inclusive end date (`YYYY-MM-DD`), only meaningful when range is "custom". */
  until: string;
}

export const EMPTY_USAGE_FILTERS: UsageFilters = {
  q: "",
  provider: "",
  model: "",
  user: "",
  character: "",
  chat: "",
  range: "all",
  since: "",
  until: "",
};

export interface UsageUrlState {
  filters: UsageFilters;
  page: number;
}

export const EMPTY_USAGE_URL_STATE: UsageUrlState = { filters: EMPTY_USAGE_FILTERS, page: 1 };

/** View-state junk falls back to the default rather than erroring out (§11.11). */
export function parseUsageUrlState(sp: RawSearchParams): UsageUrlState {
  const str = (key: string): string => firstValue(sp[key])?.slice(0, 200) ?? "";
  const rawRange = str("range");
  const pageNum = Number.parseInt(str("page"), 10);
  return {
    filters: {
      q: str("q"),
      provider: str("provider"),
      model: str("model"),
      user: str("user"),
      character: str("character"),
      chat: str("chat"),
      range: RANGE_VALUES.includes(rawRange) ? (rawRange as RangePreset) : "all",
      since: str("since"),
      until: str("until"),
    },
    page: Number.isFinite(pageNum) && pageNum >= 1 ? pageNum : 1,
  };
}

/** The same state back as a page query string (`""` when everything is default). */
export function usageUrlQuery(filters: UsageFilters, page: number): string {
  return buildSearchParams(
    [
      { key: "q" },
      { key: "provider" },
      { key: "model" },
      { key: "user" },
      { key: "character" },
      { key: "chat" },
      { key: "range", default: "all" },
      { key: "since" },
      { key: "until" },
      { key: "page", default: 1 },
    ],
    // `since`/`until` are meaningless outside a custom range — emitting them
    // would let a stale pair reappear the moment someone re-picked "Custom".
    {
      ...filters,
      since: filters.range === "custom" ? filters.since : "",
      until: filters.range === "custom" ? filters.until : "",
      page,
    },
  );
}

/**
 * The same filter state as the **API** query the table fetches — a different
 * serialization from `usageUrlQuery` above, and deliberately next to it.
 *
 * Two things differ, and both used to be silent: `page`/`limit` become
 * `limit`/`offset` (what the SQL does) and are ALWAYS emitted, and the range
 * preset is resolved to a concrete `since` instant. It lived inline in
 * `usage-table.tsx`, which is a `"use client"` module a node test cannot
 * import — so the test hand-copied the spec list, and a filter added to one
 * copy left the other green (fragility rule 3). One declaration now, imported
 * by both.
 *
 * `mode` gates the two mutually-exclusive filters: `user` is admin-only (a
 * cross-user log), `character`/`chat` are user-only (one account's library).
 */
export function usageApiQuery(
  filters: UsageFilters,
  page: number,
  { mode, pageSize }: { mode: "user" | "admin"; pageSize: number },
): string {
  // The API's `until` is exclusive; push a custom end date to end-of-day so it
  // is included.
  const since = filters.range === "custom" ? filters.since : (presetFrom(filters.range) ?? "");
  const until = filters.range === "custom" && filters.until ? `${filters.until}T23:59:59.999` : "";
  return buildSearchParams(
    [
      { key: "q" },
      { key: "provider" },
      { key: "model" },
      { key: "user" },
      { key: "character" },
      { key: "chat" },
      { key: "since" },
      { key: "until" },
      { key: "limit" },
      // No default → always emitted (a client fetch, not a canonical URL).
      { key: "offset" },
    ],
    {
      q: filters.q,
      provider: filters.provider,
      model: filters.model,
      user: mode === "admin" ? filters.user : "",
      character: mode === "user" ? filters.character : "",
      chat: mode === "user" ? filters.chat : "",
      since,
      until,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    },
  );
}

/** Start-of-range ISO timestamp for a relative preset, or null for "all"/"custom".
 *  Reads the clock HERE rather than taking it as an argument — a `Date.now()` at
 *  the call site would be an impure read inside a render (react-hooks/purity). */
export function presetFrom(range: RangePreset): string | null {
  const hours = range === "24h" ? 24 : range === "7d" ? 24 * 7 : range === "30d" ? 24 * 30 : null;
  return hours === null ? null : new Date(Date.now() - hours * 3_600_000).toISOString();
}
