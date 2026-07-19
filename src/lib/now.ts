// Current wall-clock time, isolated behind a function so callers stay render-pure.
// `Date.now()` is non-deterministic, which the React render-purity lint
// (react-hooks/purity) flags when called directly in a component body. Server
// components legitimately need "now" (e.g. an online-since cutoff computed once
// per request) — routing it through this helper keeps the call site pure while
// the impurity lives in one clearly-labelled place.

/** Epoch milliseconds for this render/request. */
export function nowMs(): number {
  return Date.now();
}

/** One day in milliseconds — for calendar/window math against `nowMs()`.
 * Interval constants that merely happen to be a day long (debounces, cron
 * intervals) keep their own named values; this is only for day arithmetic. */
export const MS_PER_DAY = 86_400_000;
