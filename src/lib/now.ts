// Current wall-clock time, isolated behind a function so callers stay render-pure.
// `Date.now()` is non-deterministic, which the React render-purity lint
// (react-hooks/purity) flags when called directly in a component body. Server
// components legitimately need "now" (e.g. an online-since cutoff computed once
// per request) — routing it through this helper keeps the call site pure while
// the impurity lives in one clearly-labelled place.

/** Epoch milliseconds for this render/request. The REAL clock — every write,
 *  TTL, reserve, rate limit, lease and cooldown uses this one. */
export function nowMs(): number {
  return Date.now();
}

// A full ISO-8601 instant with an explicit zone: `2026-09-15T12:00:00Z` or
// `…+02:00`, optional fraction. A bare date or a zoneless time is refused —
// `Date.parse` would read those in the host's zone, which is the drift this
// seam exists to remove.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

/**
 * "Now" for DISPLAY reads only — relative labels ("3d ago"), render-time
 * windows ("This week", 7/30/90-day ranges, trending), "member for N days".
 *
 * CHAR_FAKE_NOW=<ISO instant> pins it (docs/testing/visual-regression.md §4.4),
 * so a visual baseline renders the same whatever day the run happens. Contained
 * like every CHAR_FAKE_* seam: ignored under NODE_ENV=production, default off,
 * and `check:env` refuses it in a prod env file. Blank means unset (the visual
 * server switches a pin off by passing `""`). A non-blank value that is not a
 * full ISO instant THROWS — a typo that silently fell back to the real clock
 * would unpin every baseline with no signal.
 *
 * In the browser the variable is not inlined (no NEXT_PUBLIC_), so this is the
 * real `Date.now()` — which Playwright's `page.clock` pins instead.
 *
 * Never use it for business logic: a pinned instant in a reserve TTL, a rate
 * limit or a lease would be a real bug in a dev box, not a display quirk.
 */
export function displayNowMs(): number {
  const pin = process.env.NODE_ENV === "production" ? undefined : process.env.CHAR_FAKE_NOW?.trim();
  if (!pin) return Date.now();
  const ms = ISO_INSTANT.test(pin) ? Date.parse(pin) : NaN;
  if (Number.isNaN(ms)) throw new Error(`CHAR_FAKE_NOW must be a full ISO instant (e.g. 2026-09-15T12:00:00Z), got "${pin}"`);
  return ms;
}

/** One day in milliseconds — for calendar/window math against `nowMs()`.
 * Interval constants that merely happen to be a day long (debounces, cron
 * intervals) keep their own named values; this is only for day arithmetic. */
export const MS_PER_DAY = 86_400_000;
