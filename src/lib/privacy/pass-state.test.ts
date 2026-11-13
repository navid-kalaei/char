// The Privacy Pass state machine with a fake clock: the derived state at every
// boundary, and the sweep's per-row decisions over a whole lifecycle (stubbed
// wallet + email; stamps applied back onto the in-memory row like the db would).

import { describe, expect, it, vi } from "vitest";
import { passState, sweepPassRow, type PassRowLike, type SweepIo, type StampPatch } from "@/lib/privacy/pass-state";
import {
  DAY_MS,
  PASS_GRACE_DAYS,
  PASS_GRACE_MS,
  PASS_RENEWAL_WARNING_MS,
  PRIVACY_PASS_PRICE_MICRO,
} from "@/lib/privacy/pass-config";

const T0 = 1_800_000_000_000;
const END = T0 + 30 * DAY_MS;

function row(over: Partial<PassRowLike> = {}): PassRowLike {
  return {
    periodStart: T0,
    periodEnd: END,
    autoRenew: true,
    endedAt: null,
    warnedPeriodEnd: null,
    graceStartedPeriodEnd: null,
    graceEndingPeriodEnd: null,
    lapsedPeriodEnd: null,
    lastAttemptAt: null,
    ...over,
  };
}

describe("passState", () => {
  it.each([
    ["no row", null, T0, "none"],
    ["inside the period", row(), END - 1, "active"],
    ["the instant the period ends → grace", row(), END, "grace"],
    ["last ms of grace", row(), END + PASS_GRACE_MS - 1, "grace"],
    ["grace over → lapsed", row(), END + PASS_GRACE_MS, "lapsed"],
    ["ended (clawback) mid-period → lapsed, no grace", row({ endedAt: T0 + DAY_MS }), T0 + 2 * DAY_MS, "lapsed"],
    ["cancelled, period still running → active", row({ autoRenew: false }), END - 1, "active"],
    ["cancelled, period over → lapsed (no grace)", row({ autoRenew: false }), END, "lapsed"],
  ] as const)("%s", (_name, r, now, want) => {
    expect(passState(r, now)).toBe(want);
  });
});

/** A stub world: `paid` is the paid-available balance; tryRenew succeeds when it covers. */
function world(r: PassRowLike, paid: number) {
  const emails: string[] = [];
  const data: Array<{ days?: number }> = [];
  let renewCalls = 0;
  let missedCalls = 0;
  let slotFree = true;
  /** The instant the next sweep runs at (a missed-grace renewal starts there). */
  const clock = { now: 0 };
  const io: SweepIo = {
    paidAvailableMicro: vi.fn(() => Promise.resolve(paid)),
    claimWarningSlot: vi.fn(() => Promise.resolve(slotFree)),
    tryRenew: vi.fn((missedGrace?: boolean) => {
      renewCalls++;
      if (missedGrace) missedCalls++;
      if (paid < PRIVACY_PASS_PRICE_MICRO) return Promise.resolve(false);
      // What renewLocked does to the row: a grace renewal continues from
      // period_end; a missed-grace one starts a new period at `now`.
      r.periodStart = missedGrace ? clock.now : r.periodEnd;
      r.periodEnd = r.periodStart + 30 * DAY_MS;
      r.lastAttemptAt = null;
      emails.push("renewed");
      return Promise.resolve(true);
    }),
    stamp: vi.fn((p: StampPatch) => {
      Object.assign(r, p);
      return Promise.resolve();
    }),
    email: vi.fn((kind: string, d: { days?: number }) => {
      emails.push(kind);
      data.push(d);
      return Promise.resolve();
    }),
  };
  return {
    io,
    emails,
    data,
    renewCalls: () => renewCalls,
    missedCalls: () => missedCalls,
    setPaid: (v: number) => (paid = v),
    setSlotFree: (v: boolean) => (slotFree = v),
    /** Run one sweep tick at `t` (the stub's missed-grace renewal starts there). */
    tick: (t: number) => {
      clock.now = t;
      return sweepPassRow(r, t, io);
    },
  };
}

describe("sweepPassRow", () => {
  it("renews at the first tick after period end when paid balance covers it", async () => {
    const r = row();
    const w = world(r, PRIVACY_PASS_PRICE_MICRO);
    expect(await sweepPassRow(r, END + 60_000, w.io)).toBe("renewed");
    expect(r.periodStart).toBe(END);
    expect(w.emails).toEqual(["renewed"]);
  });

  it("short balance: grace_started ONCE, retries at most daily, grace_ending ONCE, lapsed ONCE", async () => {
    const r = row();
    const w = world(r, 0);
    const hour = 3_600_000;
    // Every hour across the whole grace window and a day past it.
    for (let t = END; t < END + PASS_GRACE_MS + DAY_MS; t += hour) await sweepPassRow(r, t, w.io);
    expect(w.emails.filter((k) => k === "grace_started")).toHaveLength(1);
    expect(w.emails.filter((k) => k === "grace_ending")).toHaveLength(1);
    expect(w.emails.filter((k) => k === "lapsed")).toHaveLength(1);
    // 5 days of grace, one attempt per day.
    expect(w.renewCalls()).toBe(5);
    expect(w.emails.indexOf("grace_started")).toBeLessThan(w.emails.indexOf("grace_ending"));
    expect(w.emails.indexOf("grace_ending")).toBeLessThan(w.emails.indexOf("lapsed"));
    // Grace was observed, so the lapse makes no extra "missed grace" attempt.
    expect(w.missedCalls()).toBe(0);
    // The grace email states the real grace length (it said "0 days").
    expect(w.data[w.emails.indexOf("grace_started")]).toMatchObject({ days: PASS_GRACE_DAYS });
  });

  it("sweep down for all of grace: ONE renewal attempt before lapsing, a new period from now", async () => {
    const r = row();
    const w = world(r, PRIVACY_PASS_PRICE_MICRO);
    const at = END + PASS_GRACE_MS + DAY_MS;
    expect(await w.tick(at)).toBe("renewed");
    expect(w.missedCalls()).toBe(1);
    expect(r.periodStart).toBe(at);
    expect(r.lapsedPeriodEnd).toBeNull();
  });

  it("sweep down for 40 days (longer than a whole period): ONE debit, never one per missed period", async () => {
    const r = row();
    const w = world(r, PRIVACY_PASS_PRICE_MICRO * 10);
    const at = END + 40 * DAY_MS;
    expect(await w.tick(at)).toBe("renewed");
    // Every hour for the next three days: the new period is active, nothing more is bought.
    for (let t = at + 3_600_000; t < at + 3 * DAY_MS; t += 3_600_000) await w.tick(t);
    expect(w.renewCalls()).toBe(1);
    expect(r.periodStart).toBe(at);
    expect(r.periodEnd).toBe(at + 30 * DAY_MS);
  });

  it("sweep down for all of grace, balance short: one attempt, then lapsed (once)", async () => {
    const r = row();
    const w = world(r, 0);
    expect(await sweepPassRow(r, END + PASS_GRACE_MS + DAY_MS, w.io)).toBe("lapsed");
    expect(await sweepPassRow(r, END + PASS_GRACE_MS + 2 * DAY_MS, w.io)).toBe("skip");
    expect(w.missedCalls()).toBe(1);
    expect(w.emails).toEqual(["lapsed"]);
  });

  it("renewal warning with the day's billing-notice slot taken: NOT stamped, retried on a later tick", async () => {
    const r = row();
    const w = world(r, 0);
    w.setSlotFree(false);
    expect(await sweepPassRow(r, END - 2 * DAY_MS, w.io)).toBe("skip");
    expect(r.warnedPeriodEnd).toBeNull();
    w.setSlotFree(true);
    expect(await sweepPassRow(r, END - DAY_MS, w.io)).toBe("warned");
    expect(w.emails).toEqual(["renewal_warning"]);
  });

  it("a top-up mid-grace renews on the next daily retry and stops the reminders", async () => {
    const r = row();
    const w = world(r, 0);
    await sweepPassRow(r, END, w.io); // attempt 1 fails → grace_started
    await sweepPassRow(r, END + 3_600_000, w.io); // inside the retry window: no attempt
    expect(w.renewCalls()).toBe(1);
    w.setPaid(PRIVACY_PASS_PRICE_MICRO);
    expect(await sweepPassRow(r, END + DAY_MS, w.io)).toBe("renewed");
    expect(w.emails).toEqual(["grace_started", "renewed"]);
  });

  it("cancelled (auto-renew off) → never retried, never reminded, no lapse email", async () => {
    const r = row({ autoRenew: false });
    const w = world(r, 0);
    for (const t of [END - DAY_MS, END, END + DAY_MS, END + PASS_GRACE_MS + DAY_MS]) {
      expect(await sweepPassRow(r, t, w.io)).toBe("skip");
    }
    expect(w.renewCalls()).toBe(0);
    expect(w.emails).toEqual([]);
  });

  it("ended by clawback → skipped", async () => {
    const r = row({ endedAt: T0 + DAY_MS });
    const w = world(r, PRIVACY_PASS_PRICE_MICRO);
    expect(await sweepPassRow(r, END + DAY_MS, w.io)).toBe("skip");
    expect(w.renewCalls()).toBe(0);
  });

  it("renewal_warning once per period, only inside the window and only when the balance won't cover", async () => {
    const r = row();
    const w = world(r, 0);
    expect(await sweepPassRow(r, END - PASS_RENEWAL_WARNING_MS - 1, w.io)).toBe("skip");
    expect(await sweepPassRow(r, END - PASS_RENEWAL_WARNING_MS, w.io)).toBe("warned");
    expect(await sweepPassRow(r, END - DAY_MS, w.io)).toBe("skip");
    expect(w.emails).toEqual(["renewal_warning"]);
    // Next period: warned again (the stamp is keyed by period_end).
    w.setPaid(PRIVACY_PASS_PRICE_MICRO);
    await sweepPassRow(r, END, w.io); // renews
    w.setPaid(0);
    expect(await sweepPassRow(r, r.periodEnd - DAY_MS, w.io)).toBe("warned");
  });

  it("no warning while the balance covers — and one later if it drops inside the window", async () => {
    const r = row();
    const w = world(r, PRIVACY_PASS_PRICE_MICRO);
    expect(await sweepPassRow(r, END - 2 * DAY_MS, w.io)).toBe("skip");
    expect(r.warnedPeriodEnd).toBeNull();
    w.setPaid(PRIVACY_PASS_PRICE_MICRO - 1);
    expect(await sweepPassRow(r, END - DAY_MS, w.io)).toBe("warned");
  });
});
