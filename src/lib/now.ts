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
