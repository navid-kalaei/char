// Billing timing invariants — the single source for two cross-unit couplings the
// fragility audit (#9) flagged as "enforced only by hand": a future edit or env
// override could silently break a money ordering or a UX header with a green
// build. Everything here is derived from one literal per invariant, the ordering
// is a COMPILE-TIME guard, and the money clamp survives even a hostile override.
//
// Pure module by design: NO db import. That keeps it loadable by the strip-only
// script loader (scripts/ts-register.mjs) and unit-testable under vitest without
// pulling Postgres — see timing.test.ts.

// ── 9a. Reserve TTL vs. reconcile grace/abandon (money) ─────────────────────
//
// The reserve/settle sweep depends on a strict ordering:
//
//     RESERVE_TTL (10m)  <  grace (15m)  <  abandon (60m)
//
//  - RESERVE_TTL is how long a held reserve may live before the lazy sweep
//    expires it; it is comfortably longer than the longest possible turn so a
//    real in-flight stream is never swept out from under itself.
//  - grace is how old an unsettled reserve must be before reconcile touches it;
//    it must EXCEED the TTL so an in-flight (or just-expired) stream is never
//    reconciled mid-turn = wrongful debit/refund.
//  - abandon is the terminal cutoff for a hold that never recorded a cost.
//
// All three are minutes and derive from these constants. Env/opts overrides are
// re-clamped in resolveReconcileWindow(), so the ordering holds even if someone
// sets CHAR_RECONCILE_GRACE_MIN below the TTL.
export const RESERVE_TTL_MIN = 10;
export const DEFAULT_GRACE_MIN = 15;
export const DEFAULT_ABANDON_MIN = 60;

/**
 * RESERVE_TTL as a Postgres interval literal STRING, derived from RESERVE_TTL_MIN
 * so it can't drift from the ordering constants. Consumed at wallet.ts as
 * `${RESERVE_TTL_INTERVAL}::interval` (drizzle binds it as a param, exactly as
 * the old raw "10 minutes" string did).
 */
export const RESERVE_TTL_INTERVAL = `${RESERVE_TTL_MIN} minutes`;

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/**
 * Resolve the reconcile window (minutes), applying defaults AND the ordering
 * clamp in ONE place. `grace` is floored to strictly exceed RESERVE_TTL and
 * `abandon` to be >= grace, so a caller/env override can never violate
 * `RESERVE_TTL < grace <= abandon`. Non-finite inputs (a typo'd env var parsed
 * to NaN) fall back to the defaults rather than poisoning the arithmetic.
 */
export function resolveReconcileWindow(
  opts: { graceMinutes?: number; abandonMinutes?: number } = {}
): { graceMin: number; abandonMin: number } {
  const grace = Math.max(RESERVE_TTL_MIN + 1, finiteOr(opts.graceMinutes, DEFAULT_GRACE_MIN));
  const abandon = Math.max(grace, finiteOr(opts.abandonMinutes, DEFAULT_ABANDON_MIN));
  return { graceMin: grace, abandonMin: abandon };
}

// ── 9b. Rate-limit window vs. Retry-After header (UX/correctness) ────────────
//
// Each Retry-After header MUST agree with the SQL window it advertises. The
// window sizes below are the single source: chat-rate-limit.ts builds its SQL
// via make_interval(mins => MINUTE_WINDOW_MINUTES) / make_interval(days =>
// DAY_WINDOW_DAYS) — which are exactly `interval '1 minute'` / `interval '1 day'`
// (make_interval(days => 1) preserves calendar/DST day semantics) — and the
// header derives from the SAME constants via retryAfterSecFor(). The two can't
// drift.
export const MINUTE_WINDOW_MINUTES = 1;
export const DAY_WINDOW_DAYS = 1;
export const MINUTE_WINDOW_SEC = MINUTE_WINDOW_MINUTES * 60; // 60
export const DAY_WINDOW_SEC = DAY_WINDOW_DAYS * 24 * 60 * 60; // 86_400

/**
 * Upper bound on the advised Retry-After, even for the day window. The day
 * window is SLIDING (old hits age out continuously as rows past the window are
 * pruned before each count), so a shorter re-check is both honest and kinder
 * than telling a client to "come back in 24h". This cap preserves the
 * historical 1h suggestion for the day scope; without it the day-scope header
 * would truthfully be DAY_WINDOW_SEC (86_400). Making it an explicit, named
 * constant is the point of #9: the 3600 is a deliberate cap, not a stray literal.
 */
export const RETRY_AFTER_CAP_SEC = 60 * 60; // 3_600

/** Retry-After (seconds) for a window of `windowSec`, capped at RETRY_AFTER_CAP_SEC. */
export function retryAfterSecFor(windowSec: number): number {
  return Math.min(windowSec, RETRY_AFTER_CAP_SEC);
}

// ── Risk-dashboard lookback window ──────────────────────────────────────────
//
// How many days of chargebacks/refunds the admin risk dashboard aggregates.
// Lives here (pure module, no db import) so the SQL window (wallet-analytics)
// and the "Chargebacks (30d)" card label (risk-review.tsx, a client component)
// derive from the same value and can never disagree.
export const CHARGEBACK_WINDOW_DAYS = 30;

// ── Compile-time ordering guard ─────────────────────────────────────────────
//
// These type aliases fail `tsc` if anyone edits the constants so the money
// ordering no longer holds — the invariant is guaranteed by CONSTRUCTION, not
// just by the runtime test. LessThan<A, B> resolves to `true` iff A < B; feeding
// a non-`true` into AssertTrue is a type error. (Enumerate builds the union
// 0 | 1 | … | B-1; A is < B iff it's a member.)
type Enumerate<N extends number, Acc extends number[] = []> = Acc["length"] extends N
  ? Acc[number]
  : Enumerate<N, [...Acc, Acc["length"]]>;
type LessThan<A extends number, B extends number> = A extends Enumerate<B> ? true : false;
type AssertTrue<T extends true> = T;

// If either line errors, an edit broke `RESERVE_TTL_MIN < DEFAULT_GRACE_MIN <
// DEFAULT_ABANDON_MIN`. Do not "fix" by loosening these — fix the constants.
// Not exported: the `AssertTrue<LessThan<…>>` constraint is checked at this
// declaration regardless of export, so the invariant is enforced module-locally.
type _GraceExceedsTtl = AssertTrue<LessThan<typeof RESERVE_TTL_MIN, typeof DEFAULT_GRACE_MIN>>;
type _AbandonExceedsGrace = AssertTrue<
  LessThan<typeof DEFAULT_GRACE_MIN, typeof DEFAULT_ABANDON_MIN>
>;

// ── Low-balance threshold (shared client/server) ────────────────────────────
// One threshold for BOTH the low-balance email (billing/notify.ts) and the
// sidebar wallet row's warning tint (components/nav-wallet.tsx). Expressed in
// USD here (this module is pure and client-safe; µUSD conversion happens at
// the server call site) — $1.00.
export const LOW_BALANCE_USD = 1;
