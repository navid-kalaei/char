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
const ALL = [P, B, F, W, C, M, H, H2, H3, O];
const CAMPAIGN = "refund-test-campaign";
const RUN = randomUUID().slice(0, 8);

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { credit, adjust } = await import("../src/lib/billing/wallet.ts");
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
    await pgPool.query(`DELETE FROM promo_campaign WHERE id = $1`, [CAMPAIGN]);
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
