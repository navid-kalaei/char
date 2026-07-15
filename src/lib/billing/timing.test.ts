import { describe, expect, it } from "vitest";
import {
  RESERVE_TTL_MIN,
  DEFAULT_GRACE_MIN,
  DEFAULT_ABANDON_MIN,
  RESERVE_TTL_INTERVAL,
  resolveReconcileWindow,
  MINUTE_WINDOW_MINUTES,
  DAY_WINDOW_DAYS,
  MINUTE_WINDOW_SEC,
  DAY_WINDOW_SEC,
  RETRY_AFTER_CAP_SEC,
  retryAfterSecFor,
} from "@/lib/billing/timing";

// These tests assert the INVARIANTS behind fragility-audit #9, not just today's
// numbers — a future edit that reorders the constants or unmaps a header from its
// window fails here. The compile-time ordering guard in timing.ts (the
// LessThan<...> types) is the primary defence for 9a; this is the runtime backstop
// plus the only feasible check for the override clamp and the header derivation.

describe("9a — reserve/reconcile ordering (money)", () => {
  it("holds the strict ordering RESERVE_TTL < grace < abandon", () => {
    // If this trips, the sweep can reclaim a reserve for a turn that is still
    // legitimately running (grace <= TTL) or abandon a hold before grace does its
    // work (abandon < grace) → wrongful debit/refund.
    expect(RESERVE_TTL_MIN).toBeLessThan(DEFAULT_GRACE_MIN);
    expect(DEFAULT_GRACE_MIN).toBeLessThan(DEFAULT_ABANDON_MIN);
  });

  it("derives the SQL interval string from RESERVE_TTL_MIN (call shape preserved)", () => {
    expect(RESERVE_TTL_INTERVAL).toBe(`${RESERVE_TTL_MIN} minutes`);
  });

  it("resolves defaults when no override is given", () => {
    const { graceMin, abandonMin } = resolveReconcileWindow();
    expect(graceMin).toBe(DEFAULT_GRACE_MIN);
    expect(abandonMin).toBe(DEFAULT_ABANDON_MIN);
  });

  it("clamps grace ABOVE the reserve TTL even when an override tries to go below it", () => {
    // The exact drift #9a warns about: CHAR_RECONCILE_GRACE_MIN=5 must NOT make
    // the sweep reclaim in-flight turns.
    const { graceMin, abandonMin } = resolveReconcileWindow({ graceMinutes: 5, abandonMinutes: 5 });
    expect(graceMin).toBeGreaterThan(RESERVE_TTL_MIN);
    expect(abandonMin).toBeGreaterThanOrEqual(graceMin);
  });

  it("keeps abandon >= grace when abandon is overridden below grace", () => {
    const { graceMin, abandonMin } = resolveReconcileWindow({ graceMinutes: 30, abandonMinutes: 10 });
    expect(graceMin).toBe(30);
    expect(abandonMin).toBe(30);
  });

  it("falls back to defaults on non-finite (typo'd-env → NaN) overrides", () => {
    const { graceMin, abandonMin } = resolveReconcileWindow({
      graceMinutes: Number("thirty"),
      abandonMinutes: Number.NaN,
    });
    expect(graceMin).toBe(DEFAULT_GRACE_MIN);
    expect(abandonMin).toBe(DEFAULT_ABANDON_MIN);
  });

  it("honours a legitimate over-the-floor override", () => {
    const { graceMin, abandonMin } = resolveReconcileWindow({ graceMinutes: 20, abandonMinutes: 90 });
    expect(graceMin).toBe(20);
    expect(abandonMin).toBe(90);
  });
});

describe("9b — rate-limit window vs. Retry-After header (UX)", () => {
  it("keeps window-second constants consistent with their SQL unit", () => {
    // The SQL uses make_interval(mins => MINUTE_WINDOW_MINUTES) /
    // make_interval(days => DAY_WINDOW_DAYS); the header derives from the *_SEC
    // forms of the SAME constants. This ties them together so they can't drift.
    expect(MINUTE_WINDOW_SEC).toBe(MINUTE_WINDOW_MINUTES * 60);
    expect(DAY_WINDOW_SEC).toBe(DAY_WINDOW_DAYS * 24 * 60 * 60);
  });

  it("derives the minute-scope Retry-After exactly from its window (60s)", () => {
    expect(retryAfterSecFor(MINUTE_WINDOW_SEC)).toBe(MINUTE_WINDOW_SEC);
    expect(retryAfterSecFor(MINUTE_WINDOW_SEC)).toBe(60);
  });

  it("caps the day-scope Retry-After at the explicit named cap (3600s), not the raw 86400s window", () => {
    // Decision (audit #9b): keep the historical 1h hint as a deliberate, named cap
    // rather than truthfully advertising a 24h back-off. The value is unchanged
    // from before the fix — it is just no longer a stray literal.
    expect(DAY_WINDOW_SEC).toBe(86_400);
    expect(RETRY_AFTER_CAP_SEC).toBe(3_600);
    expect(retryAfterSecFor(DAY_WINDOW_SEC)).toBe(RETRY_AFTER_CAP_SEC);
    expect(retryAfterSecFor(DAY_WINDOW_SEC)).toBe(3_600);
  });
});
