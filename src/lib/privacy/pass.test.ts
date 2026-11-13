// pass.ts decisions with the db, wallet and email stubbed: 2FA is checked
// BEFORE the wallet is touched; the top-up hook renews only in grace; the
// clawback end is immediate and once. (The real SQL, the lock and the ledger
// key are the booted suite's job.)

// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS, PASS_GRACE_MS, PRIVACY_PASS_PRICE_MICRO, PRIVACY_PASS_SOURCE } from "@/lib/privacy/pass-config";

const h = vi.hoisted(() => {
  /** db.select(...) results, in call order. */
  const selects: unknown[][] = [];
  /** Every chained call: [method, args]. */
  const calls: Array<[string, unknown[]]> = [];
  let updateReturning: unknown[] = [];
  function chain(result: () => unknown): object {
    const proxy: object = new Proxy(() => undefined, {
      get(_t, key) {
        if (key === "then") {
          return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
            Promise.resolve(result()).then(res, rej);
        }
        return (...args: unknown[]) => {
          calls.push([String(key), args]);
          return proxy;
        };
      },
    });
    return proxy;
  }
  const db = {
    select: () => {
      const r = selects.shift() ?? [];
      return chain(() => r);
    },
    update: () => chain(() => updateReturning),
  };
  return {
    selects,
    calls,
    db,
    chain,
    setUpdateReturning: (v: unknown[]) => (updateReturning = v),
    withPaidOnlyDebit: vi.fn(),
    debitPaidOnly: vi.fn(),
    txRow: null as object | null,
    sendPassEmail: vi.fn(() => Promise.resolve()),
    enabled: vi.fn(() => true),
    paidBalance: vi.fn(() => Promise.resolve(0)),
  };
});

vi.mock("@/db/index", () => ({ db: h.db, privacyPass: { userId: "user_id" } }));
vi.mock("@/db/schema/auth", () => ({ user: { id: "id", twoFactorEnabled: "tfa" } }));
vi.mock("drizzle-orm", async (orig) => ({ ...(await orig<typeof import("drizzle-orm")>()), eq: () => ({}), and: () => ({}), isNull: () => ({}), lte: () => ({}) }));
vi.mock("@/lib/billing/wallet", () => ({
  withPaidOnlyDebit: h.withPaidOnlyDebit,
  getPaidAvailableMicro: () => Promise.resolve(0),
  getPaidBalanceMicro: h.paidBalance,
}));
vi.mock("@/lib/chat/private-chat", () => ({ privateChatsEnabled: h.enabled }));
vi.mock("@/lib/privacy/pass-emails", () => ({ sendPassEmail: h.sendPassEmail, claimRenewalWarningSlot: () => Promise.resolve(true) }));
vi.mock("@/lib/report-error", () => ({ reportError: () => {} }));

import { endPassForClawback, endPassIfOverdrawn, purchaseOrRenewPass, renewPassIfInGrace, setAutoRenew } from "@/lib/privacy/pass";

const KEY = { attemptKey: "k", consentAt: 123 };

const NOW = 1_800_000_000_000;
const passRow = (periodEnd: number, over: Record<string, unknown> = {}) => ({
  userId: "u1",
  periodStart: periodEnd - 30 * DAY_MS,
  periodEnd,
  autoRenew: true,
  endedAt: null,
  ...over,
});

beforeEach(() => {
  h.selects.length = 0;
  h.calls.length = 0;
  h.txRow = null;
  h.paidBalance.mockReset().mockResolvedValue(0);
  h.setUpdateReturning([]);
  h.enabled.mockReturnValue(true);
  h.sendPassEmail.mockClear();
  h.debitPaidOnly.mockReset().mockResolvedValue({ ok: true, applied: true });
  // The locked transaction: the row re-read FOR UPDATE, then the upsert.
  h.withPaidOnlyDebit.mockReset().mockImplementation((_u: string, fn: (ctx: unknown) => unknown) =>
    fn({
      tx: {
        select: () => h.chain(() => (h.txRow ? [h.txRow] : [])),
        insert: () => h.chain(() => undefined),
      },
      paidAvailableMicro: PRIVACY_PASS_PRICE_MICRO,
      debitPaidOnly: h.debitPaidOnly,
    }),
  );
});

describe("purchaseOrRenewPass", () => {
  it("refuses without 2FA BEFORE touching the wallet", async () => {
    h.selects.push([{ on: false }]);
    const r = await purchaseOrRenewPass("u1", KEY, NOW);
    expect(r.kind).toBe("two_factor_required");
    expect(h.withPaidOnlyDebit).not.toHaveBeenCalled();
  });

  it("refuses while the launch switch is off, before 2FA or money", async () => {
    h.enabled.mockReturnValue(false);
    const r = await purchaseOrRenewPass("u1", KEY, NOW);
    expect(r.kind).toBe("unavailable");
    expect(h.withPaidOnlyDebit).not.toHaveBeenCalled();
  });

  it("with 2FA: one paid-only debit keyed `${userId}:${periodStart}`, a new period at now", async () => {
    h.txRow = null;
    h.selects.push([{ on: true }]); // 2FA
    h.selects.push([], [{ on: true }]); // the view afterwards
    const r = await purchaseOrRenewPass("u1", KEY, NOW);
    expect(r.kind).toBe("activated");
    expect(h.debitPaidOnly).toHaveBeenCalledTimes(1);
    expect(h.debitPaidOnly).toHaveBeenCalledWith(
      expect.objectContaining({
        amountMicro: PRIVACY_PASS_PRICE_MICRO,
        source: PRIVACY_PASS_SOURCE,
        refId: `u1:${NOW}`,
        // The consent is on the receipt's own ledger row.
        meta: expect.objectContaining({ consentAt: 123, attemptKey: "k" }),
      }),
    );
    expect(h.sendPassEmail).toHaveBeenCalledWith("u1", "activated", expect.anything());
  });

  it("ledger-key replay (applied:false) → already: nothing extended, no receipt", async () => {
    h.debitPaidOnly.mockResolvedValue({ ok: true, applied: false });
    h.selects.push([{ on: true }], [], [{ on: true }]);
    const r = await purchaseOrRenewPass("u1", KEY, NOW);
    expect(r.kind).toBe("already");
    expect(h.calls.some(([m]) => m === "onConflictDoUpdate")).toBe(false);
    expect(h.sendPassEmail).not.toHaveBeenCalled();
  });

  it("already active → no debit", async () => {
    h.txRow = passRow(NOW + DAY_MS);
    h.selects.push([{ on: true }], [passRow(NOW + DAY_MS)], [{ on: true }]);
    const r = await purchaseOrRenewPass("u1", KEY, NOW);
    expect(r.kind).toBe("already");
    expect(h.debitPaidOnly).not.toHaveBeenCalled();
  });

  it("paid balance short → insufficient, nothing written", async () => {
    h.txRow = null;
    h.debitPaidOnly.mockResolvedValue({ ok: false, paidAvailableMicro: 123 });
    h.selects.push([{ on: true }]);
    const r = await purchaseOrRenewPass("u1", KEY, NOW);
    expect(r).toEqual({ kind: "insufficient", requiredMicro: PRIVACY_PASS_PRICE_MICRO, paidAvailableMicro: 123 });
    expect(h.calls.some(([m]) => m === "onConflictDoUpdate")).toBe(false);
  });
});

describe("renewPassIfInGrace (the top-up hook)", () => {
  it("IN GRACE: renews at once, continuing the period from the old period_end", async () => {
    const end = NOW - DAY_MS;
    h.selects.push([passRow(end)]);
    h.txRow = passRow(end);
    expect(await renewPassIfInGrace("u1", NOW)).toBe(true);
    expect(h.debitPaidOnly).toHaveBeenCalledWith(expect.objectContaining({ refId: `u1:${end}` }));
    expect(h.sendPassEmail).toHaveBeenCalledWith("u1", "renewed", expect.anything());
  });

  it("LAPSED: does nothing (the user presses Renew)", async () => {
    h.selects.push([passRow(NOW - PASS_GRACE_MS - 1)]);
    expect(await renewPassIfInGrace("u1", NOW)).toBe(false);
    expect(h.withPaidOnlyDebit).not.toHaveBeenCalled();
  });

  it("ACTIVE: does nothing (no early second debit)", async () => {
    h.selects.push([passRow(NOW + DAY_MS)]);
    expect(await renewPassIfInGrace("u1", NOW)).toBe(false);
    expect(h.withPaidOnlyDebit).not.toHaveBeenCalled();
  });

  it("in grace at the pre-check but renewed by a racer before the lock → the in-lock guard refuses, no debit", async () => {
    const end = NOW - DAY_MS;
    h.selects.push([passRow(end)]); // unlocked pre-check: grace
    h.txRow = passRow(end + 30 * DAY_MS); // under the lock: already renewed
    expect(await renewPassIfInGrace("u1", NOW)).toBe(false);
    expect(h.withPaidOnlyDebit).toHaveBeenCalledTimes(1);
    expect(h.debitPaidOnly).not.toHaveBeenCalled();
    expect(h.sendPassEmail).not.toHaveBeenCalled();
  });
});

describe("endPassIfOverdrawn (refund / chargeback / negative adjust)", () => {
  it("PAID money negative (promo absorbed the clawback in the total) → the pass ends", async () => {
    h.paidBalance.mockResolvedValue(-1_980_000);
    h.selects.push([passRow(NOW + 10 * DAY_MS)]);
    h.setUpdateReturning([{ userId: "u1" }]);
    await endPassIfOverdrawn("u1");
    expect(h.sendPassEmail).toHaveBeenCalledWith("u1", "ended_clawback", {});
  });

  it("paid money still ≥ 0 → nothing ends", async () => {
    h.paidBalance.mockResolvedValue(0);
    await endPassIfOverdrawn("u1");
    expect(h.calls.some(([m]) => m === "set")).toBe(false);
    expect(h.sendPassEmail).not.toHaveBeenCalled();
  });
});

describe("setAutoRenew(false)", () => {
  it("mid-period → 'cancelled' with the period end", async () => {
    h.selects.push([passRow(NOW + DAY_MS)], [], [{ on: true }]);
    h.setUpdateReturning([{ periodEnd: NOW + DAY_MS }]);
    await setAutoRenew("u1", false, NOW);
    expect(h.sendPassEmail).toHaveBeenCalledWith("u1", "cancelled", { date: NOW + DAY_MS });
  });

  it("in grace → the pass ends now, so the ENDED notice (not 'keeps working until today')", async () => {
    h.selects.push([passRow(NOW - DAY_MS)], [], [{ on: true }]);
    h.setUpdateReturning([{ periodEnd: NOW - DAY_MS }]);
    await setAutoRenew("u1", false, NOW);
    expect(h.sendPassEmail).toHaveBeenCalledWith("u1", "lapsed", expect.anything());
    expect(h.sendPassEmail).not.toHaveBeenCalledWith("u1", "cancelled", expect.anything());
  });
});

describe("endPassForClawback", () => {
  it("ends an active pass NOW (reason clawback) and emails once", async () => {
    h.selects.push([passRow(NOW + 10 * DAY_MS)]);
    h.setUpdateReturning([{ userId: "u1" }]);
    expect(await endPassForClawback("u1", NOW)).toBe(true);
    expect(h.calls).toContainEqual(["set", [expect.objectContaining({ endedAt: NOW, endedReason: "clawback" })]]);
    expect(h.sendPassEmail).toHaveBeenCalledWith("u1", "ended_clawback", {});
  });

  it("a lapsed / already-ended pass is left alone, no email", async () => {
    h.selects.push([passRow(NOW + DAY_MS, { endedAt: NOW - 1 })]);
    expect(await endPassForClawback("u1", NOW)).toBe(false);
    expect(h.sendPassEmail).not.toHaveBeenCalled();
  });
});
