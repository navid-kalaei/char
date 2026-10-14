// Refund-on-account-deletion (billing-open-gaps §B4, slice 1).
//
//   npm run test:account-refund
//
// The invariants: the wallet split a user is shown before deleting is computed
// from THEIR rows only and encodes the policy (purchased-to-source only; promo,
// comps and crypto forfeit; floor; window); a ticked refund box reaches the
// tombstone and the operator alert through the real afterDelete hook, and an
// unticked one — or no request at all — records `refundRequested: false`; the
// old `retireDeletedUser(user)` call shape still works. Refunds stay manual, so
// nothing here touches Stripe.

import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDatabaseUrl } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

ensureDatabaseUrl();
// Receipts go to the fake sink (records {to, subject} only); the Discord push
// is disarmed so a dev .env can't make a test deletion page the operator.
const EMAIL_LOG = join(tmpdir(), `account-refund-tests-${process.pid}.jsonl`);
process.env.CHAR_FAKE_EMAIL_LOG = EMAIL_LOG;
delete process.env.DISCORD_BILLING_WEBHOOK_URL;

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const USD = 1_000_000;
const P = "refund-test-purchased";
const B = "refund-test-bonus";
const F = "refund-test-floor";
const W = "refund-test-window";
const C = "refund-test-crypto";
const M = "refund-test-mixed";
const H = "refund-test-hook";
const H2 = "refund-test-hook-nohdr";
const H3 = "refund-test-hook-noreq";
const O = "refund-test-other"; // isolation: never read, must never leak into another split
// F7: a spent Stripe top-up bonus nets out of the refund.
const K = "refund-test-bonus-spent";
const U = "refund-test-bonus-unspent";
const X = "refund-test-bonus-overspent";
const D = "refund-test-bonus-clawed";
const E = "refund-test-bonus-expired";
const N = "refund-test-bonus-crypto";
const Q = "refund-test-code-spent";
const O2 = "refund-test-bonus-other";
const ALL = [P, B, F, W, C, M, H, H2, H3, O, K, U, X, D, E, N, Q, O2];
const CAMPAIGN = "refund-test-campaign";
const BONUS_CAMPAIGN = "refund-test-bonus-campaign";
const RUN = randomUUID().slice(0, 8);

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { credit, adjust, debit, getBalance, expirePromoGrant, verifyBalanceInvariant } = await import("../src/lib/billing/wallet.ts");
  const { applyTopupBonus } = await import("../src/lib/billing/promo/promo.ts");
  const { handleStripeEvent } = await import("../src/lib/billing/stripe.ts");
  const { getRefundableSplit } = await import("../src/lib/billing/refund-on-delete.ts");
  const { REFUND_FLOOR_MICRO, REFUND_REQUESTED_HEADER } = await import("../src/lib/billing/refund-policy.ts");
  const { retireDeletedUser } = await import("../src/lib/auth/account-cleanup.ts");
  const { auth } = await import("../src/lib/auth/auth.ts");

  const stripe = (userId: string, usd: number, ref = randomUUID()) =>
    credit({ userId, amountMicro: usd * USD, source: "stripe", refId: `evt_${RUN}_${ref}`, meta: { kind: "topup" } });
  const crypto = (userId: string, usd: number) =>
    credit({ userId, amountMicro: usd * USD, source: "nowpayments", refId: `${RUN}_${randomUUID()}:finished`, meta: { kind: "topup" } });
  const comp = (userId: string, usd: number) =>
    credit({ userId, amountMicro: usd * USD, source: "admin", refId: randomUUID(), kind: "adjustment", meta: { kind: "admin_adjustment" } });
  const promo = async (userId: string, usd: number) => {
    const id = randomUUID();
    await pgPool.query(
      `INSERT INTO promo_redemption (id, campaign_id, code_id, user_id, amount_micro, remaining_micro, expires_at, dedupe_key)
       VALUES ($1::uuid, $2, NULL, $3, $4, $4, NULL, $5)`,
      [id, CAMPAIGN, userId, usd * USD, `${userId}:${id}`]
    );
    await credit({ userId, amountMicro: usd * USD, source: "promo", refId: id, meta: { kind: "promo_code" } });
  };
  /** A Stripe top-up the way both rails land it: the credit, then the
   *  bonus with the payment_intent recorded for the refund's claw-back. */
  const stripeWithBonus = async (userId: string, usd: number, pi: string) => {
    await stripe(userId, usd);
    return (await applyTopupBonus({ userId, provider: "stripe", topupKey: `cs_${RUN}_${pi}`, topupMicro: usd * USD, providerTxRef: pi })).grantedMicro;
  };
  /** Real spend: debit() runs consumePromoRemaining, so promo goes first. */
  const spend = (userId: string, usd: number) =>
    debit({ userId, amountMicro: usd * USD, source: "test", refId: `spend_${RUN}_${randomUUID()}`, cogs: { kind: "none", reason: "refund suite" } });
  /** The operator's dashboard refund, as Stripe delivers it: the real
   *  charge.refunded handler (no network on this branch). */
  const refundCharge = (userId: string, pi: string, micro: number) =>
    handleStripeEvent({
      id: `evt_${RUN}_${randomUUID()}`,
      type: "charge.refunded",
      data: { object: { id: `ch_${RUN}_${pi}`, currency: "usd", amount_refunded: Math.round(micro / 10_000), customer: null, metadata: { userId }, payment_intent: pi } },
    } as unknown as Stripe.Event);
  const balance = async (userId: string) => (await getBalance(userId)).balanceMicro;
  const customer = (userId: string) =>
    pgPool.query(`INSERT INTO payment_customer (user_id, provider, customer_ref) VALUES ($1, 'stripe', $2)`, [userId, `cus_${userId}`]);
  const tombstone = async (userId: string) => {
    const { rows } = await pgPool.query<{ data: Record<string, unknown> }>(`SELECT data FROM deleted_account_audit WHERE id = $1`, [userId]);
    return rows[0]?.data ?? null;
  };
  const refundOf = (data: Record<string, unknown> | null) =>
    data && typeof data.refund === "object" && data.refund !== null ? (data.refund as Record<string, unknown>) : null;
  /** Capture the alert's always-on console line for the duration of `fn`. */
  async function alerts(fn: () => Promise<void>): Promise<string[]> {
    const seen: string[] = [];
    const orig = console.error;
    console.error = (...args: unknown[]) => {
      const head = String(args[0] ?? "");
      if (head.startsWith("[payment-anomaly]")) seen.push(`${head} ${String(args[1] ?? "")}`);
      else orig(...args);
    };
    try {
      await fn();
    } finally {
      console.error = orig;
    }
    return seen;
  }

  await pgPool.query(
    `INSERT INTO promo_campaign (id, name, kind, status, config, created_by)
     VALUES ($1, 'refund suite', 'redemption_code', 'ended', '{"amountMicro":1000000}'::jsonb, $1)
     ON CONFLICT (id) DO NOTHING`,
    [CAMPAIGN]
  );

  try {
    console.log("\nThe split");
    await stripe(P, 5);
    await customer(P);
    await stripe(O, 50); // another user's money must never leak in
    await promo(O, 50);
    await customer(O);
    {
      const s = await getRefundableSplit(P);
      check("purchased only → refundable, to the stored Stripe customer", s.reason === "refundable" && s.refundableMicro === 5 * USD && s.stripeCustomerRef === `cus_${P}`, JSON.stringify(s));
      check("…and the split is purchased 5 / bonus 0", s.purchasedMicro === 5 * USD && s.promoMicro === 0);
    }
    await promo(B, 3);
    {
      const s = await getRefundableSplit(B);
      check("bonus only → bonus_only, nothing refundable", s.reason === "bonus_only" && s.refundableMicro === 0 && s.promoMicro === 3 * USD, JSON.stringify(s));
      check("…no Stripe customer on record → null, not a crash", s.stripeCustomerRef === null);
    }
    await stripe(F, 0.5);
    {
      const s = await getRefundableSplit(F);
      check("under the floor → below_floor", s.reason === "below_floor" && s.refundableMicro === 0 && REFUND_FLOOR_MICRO > 0.5 * USD, JSON.stringify(s));
    }
    await stripe(W, 5);
    await pgPool.query(`UPDATE wallet_ledger SET created_at = now() - interval '200 days' WHERE user_id = $1`, [W]);
    {
      const s = await getRefundableSplit(W);
      check("top-up older than the window → outside_window", s.reason === "outside_window" && s.refundableMicro === 0, JSON.stringify(s));
    }
    await crypto(C, 5);
    {
      const s = await getRefundableSplit(C);
      check("crypto only → crypto_only (manual)", s.reason === "crypto_only" && s.refundableMicro === 0, JSON.stringify(s));
    }
    // Mixed: $10 stripe + $2 promo + $1 comp, $3 refunded earlier, $4 spent.
    await stripe(M, 10);
    await promo(M, 2);
    await comp(M, 1);
    await adjust({ userId: M, amountMicro: -3 * USD, kind: "refund", source: "stripe", refId: `re_${RUN}`, meta: { kind: "refund", chargeId: "ch_x" } });
    await adjust({ userId: M, amountMicro: -4 * USD, kind: "adjustment", source: "admin", refId: randomUUID(), meta: { kind: "admin_adjustment" } });
    {
      // available = 10+2+1-3-4 = 6; promo remaining still 2 (raw adjust doesn't
      // consume grants) → non-promo 4; stripe net 10-3 = 7 → purchased 4 (the
      // $1 comp is assumed spent first and never raises the cap).
      const s = await getRefundableSplit(M);
      check("mixed wallet: promo forfeits, comp never raises the cap, clawback nets it", s.reason === "refundable" && s.refundableMicro === 4 * USD && s.promoMicro === 2 * USD && s.purchasedMicro === 4 * USD, JSON.stringify(s));
    }
    {
      const o = await getRefundableSplit(O);
      const p = await getRefundableSplit(P);
      check("isolation: user O's $100 never shows in P's split", p.availableMicro === 5 * USD && o.availableMicro === 100 * USD);
    }

    console.log("\nF7: a spent Stripe bonus nets out, so the claw-back can't go negative");
    // 20% first-top-up bonus, live only for this block.
    await pgPool.query(
      `INSERT INTO promo_campaign (id, name, kind, status, config, created_by)
       VALUES ($1, 'refund suite bonus', 'topup_bonus', 'active', '{"minTopupMicro":0,"bonusPercent":20,"everyTopup":false,"expiresDays":30}'::jsonb, $1)
       ON CONFLICT (id) DO NOTHING`,
      [BONUS_CAMPAIGN]
    );
    try {
      check("the bonus campaign grants 20% on a Stripe top-up", (await stripeWithBonus(K, 20, `pi_${RUN}_K`)) === 4 * USD);
      await spend(K, 4);
      {
        const s = await getRefundableSplit(K);
        check("worked example: $20 + $4 bonus, $4 spent → $16 back (was $20)", s.reason === "refundable" && s.refundableMicro === 16 * USD && s.bonusUsedMicro === 4 * USD && s.purchasedMicro === 20 * USD, JSON.stringify(s));
        await refundCharge(K, `pi_${RUN}_K`, s.refundableMicro);
        const inv = await verifyBalanceInvariant(K);
        check("…the real charge.refunded claws $16 + the $4 bonus and the wallet ends at $0, not −$4", (await balance(K)) === 0 && inv.ok, `balance=${await balance(K)}`);
      }

      await stripeWithBonus(U, 20, `pi_${RUN}_U`);
      {
        const s = await getRefundableSplit(U);
        check("bonus unspent → it forfeits, the $20 refunds in full", s.reason === "refundable" && s.refundableMicro === 20 * USD && s.promoMicro === 4 * USD && s.bonusUsedMicro === 0, JSON.stringify(s));
        await refundCharge(U, `pi_${RUN}_U`, s.refundableMicro);
        check("…claw-back leaves $0", (await balance(U)) === 0);
      }

      await stripeWithBonus(X, 20, `pi_${RUN}_X`);
      await spend(X, 10);
      {
        const s = await getRefundableSplit(X);
        check("spent past the bonus ($10 of $24) → $10 back, off the refund itself", s.reason === "refundable" && s.refundableMicro === 10 * USD, JSON.stringify(s));
        await refundCharge(X, `pi_${RUN}_X`, s.refundableMicro);
        check("…claw-back leaves $0", (await balance(X)) === 0);
      }

      // Charge A refunded earlier (its bonus already clawed), then a $20 top-up
      // with no bonus (first-top-up campaign): the clawed bonus isn't netted twice.
      await stripeWithBonus(D, 20, `pi_${RUN}_DA`);
      await spend(D, 4);
      await refundCharge(D, `pi_${RUN}_DA`, 20 * USD);
      check("an earlier full refund claws the charge + bonus (−$4 ghost, pre-F7 shape)", (await balance(D)) === -4 * USD, `balance=${await balance(D)}`);
      check("…a later top-up earns no second first-top-up bonus", (await stripeWithBonus(D, 20, `pi_${RUN}_DB`)) === 0);
      {
        const s = await getRefundableSplit(D);
        check("an already-clawed bonus is not netted again → the $16 left refunds", s.reason === "refundable" && s.refundableMicro === 16 * USD && s.bonusUsedMicro === 0, JSON.stringify(s));
      }

      // $1 of the bonus spent, the other $3 expired (the sweep clawed it): only
      // the $1 nets out, and the claw-back takes $1, not the whole $4 again.
      await stripeWithBonus(E, 20, `pi_${RUN}_E`);
      await spend(E, 1);
      await pgPool.query(`UPDATE promo_redemption SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [E]);
      const { rows: eGrant } = await pgPool.query<{ id: string }>(`SELECT id FROM promo_redemption WHERE user_id = $1`, [E]);
      const eId = eGrant[0]?.id ?? "";
      await expirePromoGrant({ userId: E, redemptionId: eId });
      {
        const s = await getRefundableSplit(E);
        check("expired bonus: only the $1 spent nets out → $19 back", s.reason === "refundable" && s.refundableMicro === 19 * USD && s.bonusUsedMicro === 1 * USD, JSON.stringify(s));
        await refundCharge(E, `pi_${RUN}_E`, s.refundableMicro);
        check("…claw-back skips what expiry already took and leaves $0, not −$3", (await balance(E)) === 0, `balance=${await balance(E)}`);
      }

      // A crypto top-up's bonus (spent) and a spent promo code never net out:
      // no card refund can claw them.
      await crypto(N, 10);
      await applyTopupBonus({ userId: N, provider: "nowpayments", topupKey: `np_${RUN}_N`, topupMicro: 10 * USD, providerTxRef: `np_${RUN}_N` });
      await stripe(N, 20);
      await spend(N, 2);
      {
        const s = await getRefundableSplit(N);
        check("spent crypto bonus is not netted → the $20 card money refunds", s.reason === "refundable" && s.refundableMicro === 20 * USD && s.bonusUsedMicro === 0, JSON.stringify(s));
      }
      await stripe(Q, 20);
      await promo(Q, 4);
      await spend(Q, 4);
      {
        const s = await getRefundableSplit(Q);
        check("spent promo code is not netted → $20 back", s.reason === "refundable" && s.refundableMicro === 20 * USD && s.bonusUsedMicro === 0, JSON.stringify(s));
      }

      // Isolation: another user's spent Stripe bonus never reaches K's or P's split.
      await stripeWithBonus(O2, 50, `pi_${RUN}_O2`);
      await spend(O2, 10);
      {
        const o2 = await getRefundableSplit(O2);
        const p = await getRefundableSplit(P);
        check("isolation: O2's $10 spent bonus nets only O2's refund", o2.bonusUsedMicro === 10 * USD && p.bonusUsedMicro === 0 && p.refundableMicro === 5 * USD, JSON.stringify({ o2, p }));
      }
    } finally {
      await pgPool.query(`UPDATE promo_campaign SET status = 'ended' WHERE id = $1`, [BONUS_CAMPAIGN]);
    }

    console.log("\nThe tombstone");
    {
      const refund = await getRefundableSplit(P);
      const fired = await alerts(() => retireDeletedUser({ id: P, email: `${P}@example.com`, name: "P" }, { refundRequested: true, refund }));
      const data = await tombstone(P);
      check("refundRequested: true lands on the tombstone", data?.refundRequested === true, JSON.stringify(data));
      check("…with the split and the Stripe customer", refundOf(data)?.refundableMicro === 5 * USD && refundOf(data)?.stripeCustomerRef === `cus_${P}`);
      check("…and the operator alert fires once, keyed by the user", fired.length === 1 && fired[0]?.includes("account-deletion-refund-requested") === true && fired[0]?.includes(`"refId":"${P}"`) === true, fired.join("|"));
    }
    {
      const refund = await getRefundableSplit(B);
      const fired = await alerts(() => retireDeletedUser({ id: B, email: null, name: null }, { refundRequested: true, refund }));
      check("a request with nothing refundable records the figures but does NOT alert", (await tombstone(B))?.refundRequested === true && refundOf(await tombstone(B))?.reason === "bonus_only" && fired.length === 0, fired.join("|"));
    }
    {
      const fired = await alerts(() => retireDeletedUser({ id: F, email: null, name: null }));
      const data = await tombstone(F);
      check("the old call shape still works: refundRequested false, refund null", data?.refundRequested === false && data?.refund === null && fired.length === 0, JSON.stringify(data));
    }
    {
      const fired = await alerts(() => retireDeletedUser({ id: C, email: null, name: null }, { refundRequested: true, refund: null }));
      check("a request whose split could not be read STILL alerts (operator must look)", fired.length === 1 && fired[0]?.includes("split_unavailable") === true, fired.join("|"));
    }

    console.log("\nThe afterDelete hook");
    const afterDelete = auth.options.user?.deleteUser?.afterDelete;
    check("the hook is wired", typeof afterDelete === "function");
    if (afterDelete) {
      const hookUser = (id: string) =>
        ({ id, email: `${id}@example.com`, name: id, emailVerified: true, createdAt: new Date(), updatedAt: new Date() }) as unknown as Parameters<typeof afterDelete>[0];
      await stripe(H, 7);
      await customer(H);
      const fired = await alerts(() => afterDelete(hookUser(H), new Request("http://char.test/api/auth/delete-user", { method: "POST", headers: { [REFUND_REQUESTED_HEADER]: "1" } })));
      const data = await tombstone(H);
      check("header present → tombstone refundRequested true with the live split", data?.refundRequested === true && refundOf(data)?.refundableMicro === 7 * USD, JSON.stringify(data));
      check("…and the alert fires", fired.length === 1, fired.join("|"));
      await stripe(H2, 7);
      const fired2 = await alerts(() => afterDelete(hookUser(H2), new Request("http://char.test/api/auth/delete-user", { method: "POST" })));
      const data2 = await tombstone(H2);
      check("header absent → refundRequested false, split still recorded, no alert", data2?.refundRequested === false && refundOf(data2)?.refundableMicro === 7 * USD && fired2.length === 0, JSON.stringify(data2));
      await stripe(H3, 7);
      const fired3 = await alerts(() => afterDelete(hookUser(H3), undefined));
      check("no request at all (server-side delete) → false, no crash, no alert", (await tombstone(H3))?.refundRequested === false && fired3.length === 0);
      const log = await readFile(EMAIL_LOG, "utf8").catch(() => "");
      const receipts = log.split("\n").filter((l) => l.includes(`${H}@example.com`) && l.includes("deleted"));
      check("the deletion receipt was sent through the hook", receipts.length === 1, log.slice(0, 200));
    }
  } finally {
    await wipeTestFootprint(pgPool, { ids: ALL, keepUsers: true });
    await pgPool.query(`DELETE FROM promo_campaign WHERE id = ANY($1::text[])`, [[CAMPAIGN, BONUS_CAMPAIGN]]);
    await rm(EMAIL_LOG, { force: true });
    console.log(`\n  ${pass} passed, ${fail} failed`);
    await pgPool.end();
    if (fail > 0) process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
