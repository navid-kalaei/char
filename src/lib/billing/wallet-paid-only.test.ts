// The paid-only debit (the Privacy Pass): paid-available = balance − held −
// promo that still has money left (expired or not); a short balance writes NOTHING; a covered one writes ONE
// ledger debit that does not draw down promo grants. The db is a stub that
// records what the locked transaction did.

// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const executes: unknown[] = [];
  const inserts: string[] = [];
  /** Every `.values(...)` row an insert wrote. */
  const values: Array<Record<string, unknown>> = [];
  let lockedBalance = 0;
  let heldPromo = { held: "0", promo: "0" };
  function chain(result: unknown): object {
    const p: object = new Proxy(() => undefined, {
      get(_t, key) {
        if (key === "then") return (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
        return (...args: unknown[]) => {
          if (key === "values") values.push(args[0] as Record<string, unknown>);
          return p;
        };
      },
    });
    return p;
  }
  const tx = {
    execute: (q: unknown) => {
      executes.push(q);
      // 1st: the FOR UPDATE wallet lock; 2nd: held + promo; anything else would
      // be promo consumption (which a paid-only debit must not do).
      if (executes.length === 1) return Promise.resolve({ rows: [{ balance_micro: String(lockedBalance) }] });
      if (executes.length === 2) return Promise.resolve({ rows: [heldPromo] });
      return Promise.resolve({ rows: [] });
    },
    insert: (table: { _name?: string }) => {
      inserts.push(table._name ?? "?");
      return chain([{ id: "row1" }]);
    },
    update: () => chain(undefined),
  };
  return {
    executes,
    inserts,
    values,
    tx,
    set: (balance: number, held: number, promo: number) => {
      lockedBalance = balance;
      heldPromo = { held: String(held), promo: String(promo) };
    },
  };
});

vi.mock("@/db/index", () => ({
  db: { transaction: (fn: (tx: unknown) => unknown) => fn(h.tx) },
  wallet: { _name: "wallet", userId: "user_id" },
  walletLedger: { _name: "wallet_ledger", source: "source", refId: "ref_id", id: "id" },
  walletReserve: { _name: "wallet_reserve" },
  clawbackReview: { _name: "clawback_review" },
}));

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { paidAvailableFrom, withPaidOnlyDebit } from "@/lib/billing/wallet";

const debit = { amountMicro: 5, source: "privacy_pass", refId: "u1:1", cogs: { kind: "none" as const, reason: "no_cogs" } };

beforeEach(() => {
  h.executes.length = 0;
  h.inserts.length = 0;
  h.values.length = 0;
});

describe("the held + promo read", () => {
  it("counts EVERY grant with remaining > 0 — an expired-but-unswept grant's money is still in the balance", async () => {
    h.set(10, 0, 0);
    await withPaidOnlyDebit("u1", () => Promise.resolve());
    const text = new PgDialect().sqlToQuery(h.executes[1] as SQL).sql;
    expect(text).toMatch(/FROM promo_redemption\s+WHERE user_id = \$\d+ AND remaining_micro > 0\)/);
    expect(text).not.toMatch(/expires_at/);
  });
});

describe("paidAvailableFrom", () => {
  it("is balance − held − promo remaining", () => {
    expect(paidAvailableFrom(10, 0, 0)).toBe(10);
    expect(paidAvailableFrom(10, 3, 0)).toBe(7);
    expect(paidAvailableFrom(10, 3, 6)).toBe(1);
    // A clawback can leave promo above the balance: never "available".
    expect(paidAvailableFrom(2, 0, 6)).toBe(-4);
  });
});

describe("withPaidOnlyDebit", () => {
  it("promo-only money does not cover it → ok:false, no ledger row", async () => {
    h.set(10, 0, 6); // paid = 4 < 5
    const r = await withPaidOnlyDebit("u1", (ctx) => ctx.debitPaidOnly(debit));
    expect(r).toEqual({ ok: false, paidAvailableMicro: 4 });
    expect(h.inserts).not.toContain("wallet_ledger");
  });

  it("holds count against paid money", async () => {
    h.set(10, 6, 0); // paid = 4
    const r = await withPaidOnlyDebit("u1", (ctx) => ctx.debitPaidOnly(debit));
    expect(r.ok).toBe(false);
  });

  it("covered → ONE ledger debit and NO promo consumption", async () => {
    h.set(10, 0, 5); // paid = 5
    const r = await withPaidOnlyDebit("u1", (ctx) => ctx.debitPaidOnly(debit));
    expect(r).toEqual({ ok: true, applied: true });
    expect(h.inserts.filter((t) => t === "wallet_ledger")).toHaveLength(1);
    // A DEBIT of exactly the amount, negative, off the locked balance.
    expect(h.values.filter((v) => "kind" in v)).toEqual([
      expect.objectContaining({ kind: "debit", amountMicro: -5, balanceAfterMicro: 5, source: "privacy_pass", refId: "u1:1" }),
    ]);
    // lock + held/promo read only — a promo-first debit would run a third
    // query (SELECT … FROM promo_redemption … FOR UPDATE).
    expect(h.executes).toHaveLength(2);
  });

  it("one debit per lock", async () => {
    h.set(100, 0, 0);
    await expect(
      withPaidOnlyDebit("u1", async (ctx) => {
        await ctx.debitPaidOnly(debit);
        return ctx.debitPaidOnly({ ...debit, refId: "u1:2" });
      }),
    ).rejects.toThrow(/one paid-only debit/);
  });
});
