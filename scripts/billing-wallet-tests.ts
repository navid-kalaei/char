// DB-level unit tests for the wallet functions that the pure pricing suite and
// the HTTP audit can't reach directly: the swept-reserve settle (no revenue
// leak) and the per-charge refund DELTA clawback. Runs against the dev Postgres
// with a throwaway user id and cleans up after itself.
//
//   node scripts/billing-wallet-tests.ts        (needs DATABASE_URL / .env.local + DB up)
//
// Skips LOUDLY (exit 0) if the DB isn't reachable, so `npm run test:billing`
// stays green on a machine without the local Postgres running.

import { readFileSync } from "node:fs";
import pg from "pg";
// Pure module (no DB at import) — safe to import statically. Used by the Item 11
// COGS-base persistence section to build the meta EXACTLY as the chat/summary/
// extraction call sites do, then assert it round-trips through the ledger JSONB.
import { quoteBaseCostMicro } from "../src/lib/billing/usage-pricing.ts";

// pgPool in lib/auth/db reads process.env.DATABASE_URL AT IMPORT — set it from
// .env.local BEFORE importing the wallet module (hence the dynamic import below).
if (!process.env.DATABASE_URL) {
  try {
    const raw = readFileSync(".env.local", "utf8");
    const m = raw.match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1]?.trim().replace(/^["']|["']$/g, "");
  } catch {
    /* ignore */
  }
}

const USER = "audit-wallet-test-user";
const USER2 = "audit-wallet-conc-user"; // isolated user for the concurrency sections
const USER3 = "audit-wallet-summary-user"; // isolated user for the reserve-less debit section
const USER4 = "audit-wallet-negalert-user"; // isolated user for the negative-balance alert section
const USER5 = "audit-wallet-basecost-user"; // isolated user for the COGS-base persistence section (Item 11)
const USER6 = "audit-wallet-xsource-user"; // isolated user for the cross-source clawback section
const USER7 = "audit-wallet-paywatch-user"; // isolated user for the payment-watch sweep section
const USER8 = "audit-wallet-npsweep-user"; // isolated user for the NOWPayments reconcile-sweep section
const CHARGE = "ch_audit_test";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  console.log("\nWallet DB tests");
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    process.exit(0);
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("SELECT 1");
  } catch {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m Postgres not reachable (start the dev DB to run these)");
    await pool.end().catch(() => {});
    process.exit(0);
  }

  const {
    reserveForTurn, settleTurn, releaseReserve, clawbackForCharge, getBalance, adjust, debit,
    markClawbackReviewed, verifyBalanceInvariant, cogsFromQuote,
  } = await import("../src/lib/billing/wallet.ts");
  // These wallet-mechanics cases charge without any provider call behind them —
  // the honest DebitCogs is "none", which also keeps them out of the priced
  // subset the margin suites assert on.
  const NO_COGS = { kind: "none", reason: "wallet-mechanics test debit" } as const;
  const {
    getNegativeWallets, getClawbackEvents, getRiskCounts,
  } = await import("../src/lib/billing/wallet-analytics.ts");
  // Tables are owned by the boot-time migrator (migrations own the schema).

  const cleanup = async () => {
    for (const u of [USER, USER2, USER3, USER4, USER5, USER6, USER7, USER8]) {
      await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM wallet WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM payment_topup WHERE user_id=$1", [u]);
    }
    await pool.query("DELETE FROM clawback_review WHERE source='stripe' AND (ref_id LIKE 'evt_%' OR ref_id LIKE 'cevt_%')");
  };
  const heldMicro = async (u: string) =>
    Number((await pool.query<{ s: string }>(`SELECT COALESCE(SUM(amount_micro),0) AS s FROM wallet_reserve WHERE user_id=$1 AND status='held'`, [u])).rows[0]?.s ?? 0);
  const bal2 = async (u: string) => (await getBalance(u)).balanceMicro;
  const bal = async () => (await getBalance(USER)).balanceMicro;

  try {
    await cleanup();

    // ── Sweep-settle: a swept (expired) hold still settles & debits ────────────
    console.log("\nSwept reserve still settles (no revenue leak)");
    await adjust({ userId: USER, amountMicro: 1_000_000, kind: "adjustment", source: "test", refId: "seed" });
    check("seed balance = $1.00", (await bal()) === 1_000_000);

    const r = await reserveForTurn({ userId: USER, maxCostMicro: 100_000, priceKnown: true, model: "gpt-4o-mini", chatId: "c" });
    check("reserve granted", r.ok === true);
    const reserveId = r.ok ? r.reserveId : "";

    // Simulate the lazy sweep expiring the hold mid-flight.
    await pool.query("UPDATE wallet_reserve SET status='expired' WHERE id=$1", [reserveId]);

    const s1 = await settleTurn({ userId: USER, reserveId, actualCostMicro: 80_000, cogs: NO_COGS });
    check("settle debits a SWEPT reserve (was a no-op before the fix)", s1.debited === true);
    check("balance debited by exactly $0.08", (await bal()) === 920_000, `${await bal()}µ`);

    const s2 = await settleTurn({ userId: USER, reserveId, actualCostMicro: 80_000, cogs: NO_COGS });
    check("re-settle is idempotent (no double-debit)", s2.debited === false);
    check("balance unchanged after replay", (await bal()) === 920_000, `${await bal()}µ`);

    // ── Released reserve is never charged ──────────────────────────────────────
    console.log("\nReleased reserve is never charged");
    const r2 = await reserveForTurn({ userId: USER, maxCostMicro: 100_000, priceKnown: true, model: "gpt-4o-mini", chatId: "c" });
    const r2id = r2.ok ? r2.reserveId : "";
    await releaseReserve(USER, r2id);
    const s3 = await settleTurn({ userId: USER, reserveId: r2id, actualCostMicro: 50_000, cogs: NO_COGS });
    check("settle after release does NOT debit", s3.debited === false);
    check("balance still $0.92", (await bal()) === 920_000, `${await bal()}µ`);

    // ── Release frees an EXPIRED hold too (audit S8) ──────────────────────────
    console.log("\nRelease matches an expired hold");
    const r3 = await reserveForTurn({ userId: USER, maxCostMicro: 100_000, priceKnown: true, model: "gpt-4o-mini", chatId: "c" });
    const r3id = r3.ok ? r3.reserveId : "";
    await pool.query("UPDATE wallet_reserve SET status='expired' WHERE id=$1", [r3id]);
    await releaseReserve(USER, r3id);
    const r3row = await pool.query<{ status: string }>("SELECT status FROM wallet_reserve WHERE id=$1", [r3id]);
    check("releaseReserve flips an `expired` hold to released", r3row.rows[0]?.status === "released", r3row.rows[0]?.status);
    const s4 = await settleTurn({ userId: USER, reserveId: r3id, actualCostMicro: 50_000, cogs: NO_COGS });
    check("a late settle on the released hold does NOT debit", s4.debited === false);
    check("balance still $0.92", (await bal()) === 920_000, `${await bal()}µ`);

    // ── Refund DELTA: cumulative amount_refunded isn't double-counted ──────────
    console.log("\nPartial refunds claw only the delta");
    const c1 = await clawbackForCharge({ userId: USER, chargeId: CHARGE, cumulativeClawMicro: 300_000, kind: "refund", source: "stripe", refId: "evt_1" });
    check("first refund claws $0.30", c1.clawedMicro === 300_000, `${c1.clawedMicro}µ`);
    check("balance now $0.62", (await bal()) === 620_000, `${await bal()}µ`);

    const c2 = await clawbackForCharge({ userId: USER, chargeId: CHARGE, cumulativeClawMicro: 500_000, kind: "refund", source: "stripe", refId: "evt_2" });
    check("second event (cumulative $0.50) claws only the $0.20 DELTA", c2.clawedMicro === 200_000, `${c2.clawedMicro}µ`);
    check("balance now $0.42 (total clawed $0.50, not $0.80)", (await bal()) === 420_000, `${await bal()}µ`);

    const c3 = await clawbackForCharge({ userId: USER, chargeId: CHARGE, cumulativeClawMicro: 500_000, kind: "refund", source: "stripe", refId: "evt_3" });
    check("no further claw when cumulative unchanged (delta ≤ 0)", c3.clawedMicro === 0 && c3.applied === false);

    const replay = await clawbackForCharge({ userId: USER, chargeId: CHARGE, cumulativeClawMicro: 300_000, kind: "refund", source: "stripe", refId: "evt_1" });
    check("replaying event_1 adds nothing (idempotent)", replay.clawedMicro === 0);
    check("final balance still $0.42", (await bal()) === 420_000, `${await bal()}µ`);

    // ── Clawback budgets are per (source, chargeId) ────────────────────────────
    // Charge-id namespaces are per-provider: the same id string on two rails must
    // NOT share one cumulative budget (the second rail's claw would read the first
    // rail's rows as "already clawed" and silently under-claw).
    console.log("\nClawback budgets are per-source (same chargeId on two rails)");
    await adjust({ userId: USER6, amountMicro: 1_000_000, kind: "adjustment", source: "test", refId: "xsrc-seed" });
    const x1 = await clawbackForCharge({ userId: USER6, chargeId: "ch_xsrc", cumulativeClawMicro: 100_000, kind: "refund", source: "stripe", refId: "xevt_stripe_1" });
    check("first source claws its full $0.10", x1.clawedMicro === 100_000, `${x1.clawedMicro}µ`);
    const x2 = await clawbackForCharge({ userId: USER6, chargeId: "ch_xsrc", cumulativeClawMicro: 100_000, kind: "refund", source: "crypto", refId: "xevt_crypto_1" });
    check("same chargeId on a SECOND source claws its full $0.10 (independent budget)", x2.clawedMicro === 100_000, `${x2.clawedMicro}µ`);
    check("balance reflects both claws ($1.00 − $0.20)", (await bal2(USER6)) === 800_000, `${await bal2(USER6)}µ`);
    const x3 = await clawbackForCharge({ userId: USER6, chargeId: "ch_xsrc", cumulativeClawMicro: 100_000, kind: "refund", source: "crypto", refId: "xevt_crypto_1" });
    check("replay on the second source is a no-op", x3.clawedMicro === 0 && x3.applied === false);

    // ── Payment-watch sweeps against the real schema (fragility rule 15) ───────
    // The three SQL detectors (stuck topups / velocity / clawback rate) are only
    // verified by execution; the burst counters have their own vitest unit.
    console.log("\nPayment-watch sweeps (stuck topup, velocity, clawback rate)");
    {
      const { runPaymentWatchSweep, recentTopupCreations } = await import("../src/lib/billing/payment-watch.ts");
      // Seed: one 26h-old 'created' checkout (webhook never arrived) + five
      // checkouts inside the last hour (card-testing velocity) — all on USER7.
      const stuckRef = `pw_stuck_${Date.now()}`;
      await pool.query(
        `INSERT INTO payment_topup (id, user_id, provider, provider_ref, amount_micro, status, created_at)
         VALUES (gen_random_uuid(), $1, 'stripe', $2, 10000000, 'created', now() - interval '26 hours')`,
        [USER7, stuckRef]
      );
      for (let i = 0; i < 5; i++) {
        await pool.query(
          `INSERT INTO payment_topup (id, user_id, provider, provider_ref, amount_micro, status)
           VALUES (gen_random_uuid(), $1, 'stripe', $2, 10000000, 'created')`,
          [USER7, `pw_vel_${Date.now()}_${i}`]
        );
      }
      const stuckId =
        (await pool.query<{ id: string }>("SELECT id FROM payment_topup WHERE provider_ref=$1", [stuckRef]))
          .rows[0]?.id ?? "";

      // The topup route's hourly cap counts through the same helper: last-hour
      // rows only (the 26h-old stuck row must NOT count against the cap).
      const recent = await recentTopupCreations(USER7);
      check("recentTopupCreations counts last-hour rows only (5, not 6)", recent === 5, String(recent));

      const first = await runPaymentWatchSweep();
      const stuckF = first.findings.find((f) => f.scope === "topup-stuck" && f.topupId === stuckId);
      check(
        "26h-old 'created' topup is found as topup-stuck, carrying user + amount",
        !!stuckF && stuckF.scope === "topup-stuck" && stuckF.provider === "stripe" &&
          stuckF.ageHours >= 25 && stuckF.userId === USER7 && stuckF.amountUsd === 10,
        JSON.stringify(first.findings)
      );
      const velF = first.findings.find((f) => f.scope === "topup-velocity" && f.userId === USER7);
      check(
        "5 checkouts in an hour flag topup-velocity with the window total ($50)",
        !!velF && velF.scope === "topup-velocity" && velF.count >= 5 && velF.amountUsd === 50,
        JSON.stringify(first.findings)
      );
      // This suite itself wrote ≥4 refund/chargeback ledger rows above — over
      // the platform-wide 7d window that clears the default threshold of 3.
      const clawF = first.findings.find((f) => f.scope === "clawback-rate");
      check(
        "clawback-rate fires at ≥3 clawbacks in 7d and names top offenders",
        !!clawF && clawF.scope === "clawback-rate" && clawF.clawbacks >= 3 &&
          clawF.topUsers.length >= 1 && clawF.topUsers.every((u) => u.userId.length > 0),
        JSON.stringify(first.findings)
      );
      check(
        "first sweep ALERTS all three (per-process dedupe starts clean)",
        first.alerted.some((f) => f.scope === "topup-stuck" && f.topupId === stuckId) &&
          first.alerted.some((f) => f.scope === "topup-velocity" && f.userId === USER7) &&
          first.alerted.some((f) => f.scope === "clawback-rate"),
        JSON.stringify(first.alerted)
      );

      const second = await runPaymentWatchSweep();
      check(
        "second sweep still FINDS the stuck row",
        second.findings.some((f) => f.scope === "topup-stuck" && f.topupId === stuckId)
      );
      check(
        "second sweep does NOT re-alert (stuck id, velocity hour-bucket, clawback day all deduped)",
        !second.alerted.some(
          (f) =>
            (f.scope === "topup-stuck" && f.topupId === stuckId) ||
            (f.scope === "topup-velocity" && f.userId === USER7) ||
            f.scope === "clawback-rate"
        ),
        JSON.stringify(second.alerted)
      );
    }

    // ── NOWPayments reconcile sweep against the real schema (rule 15) ──────────
    // The sweep's SQL + shared settle core are only verified by execution. The
    // provider HTTP is faked (CHAR_FAKE_NOWPAYMENTS), so the "API truth" is
    // encoded in each row's pay:<fake:…> ref; crediting/idempotency run REAL.
    console.log("\nNOWPayments reconcile sweep (poll → settle, idempotent)");
    {
      process.env.NOWPAYMENTS_API_KEY = "test-api-key";
      process.env.NOWPAYMENTS_IPN_SECRET = "test-ipn-secret";
      process.env.CHAR_FAKE_NOWPAYMENTS = "1";
      const { runNowpaymentsReconcileSweep } = await import("../src/lib/billing/nowpayments.ts");
      // Seed on USER8, all 30 min old (past the sweep's 10-min IPN grace):
      //  A: waiting, pay: ref whose fake API says finished   → must credit $16.
      //  B: waiting, pay: ref whose fake API says confirming → poll + persist only.
      //  C: created, inv: ref (no IPN ever arrived)          → unpollable; the
      //     stuck detector owns it (cooperation, not duplication).
      await pool.query(
        `INSERT INTO payment_topup (id, user_id, provider, provider_ref, amount_micro, status, created_at) VALUES
         (gen_random_uuid(), $1, 'nowpayments', 'pay:fake:finished:16',   16000000, 'waiting', now() - interval '30 minutes'),
         (gen_random_uuid(), $1, 'nowpayments', 'pay:fake:confirming:16', 16000000, 'waiting', now() - interval '30 minutes'),
         (gen_random_uuid(), $1, 'nowpayments', 'inv:9999999',            16000000, 'created', now() - interval '30 minutes')`,
        [USER8]
      );
      const npBefore = await bal2(USER8);
      const first = await runNowpaymentsReconcileSweep();
      check("sweep polls the two pay: rows, skips the inv: row", first.checked === 2, JSON.stringify(first));
      check("sweep settles exactly the finished payment", first.settled === 1, JSON.stringify(first));
      check(
        "sweep credited $16.00 through the normal credit path",
        (await bal2(USER8)) - npBefore === 16_000_000,
        `${(await bal2(USER8)) - npBefore}µ`
      );
      const npRows = await pool.query<{ provider_ref: string; status: string }>(
        "SELECT provider_ref, status FROM payment_topup WHERE user_id=$1", [USER8]
      );
      const npRow = (ref: string) => npRows.rows.find((r) => r.provider_ref === ref);
      check("settled row marked finished", npRow("pay:fake:finished:16")?.status === "finished", JSON.stringify(npRows.rows));
      check("pending row's polled status persisted", npRow("pay:fake:confirming:16")?.status === "confirming", JSON.stringify(npRows.rows));
      check("inv: row left for the stuck detector", npRow("inv:9999999")?.status === "created", JSON.stringify(npRows.rows));

      const second = await runNowpaymentsReconcileSweep();
      check("re-run polls only the still-pending row", second.checked === 1, JSON.stringify(second));
      check("re-run settles nothing (finished row is terminal)", second.settled === 0, JSON.stringify(second));
      check("balance unchanged after re-run (idempotent)", (await bal2(USER8)) - npBefore === 16_000_000);
    }

    // ── Risk helpers: negative wallets, clawback queue, mark-reviewed ──────────
    console.log("\nRisk view helpers");
    // Push the user negative with a chargeback that exceeds the remaining balance.
    const cb = await clawbackForCharge({ userId: USER, chargeId: "ch_cb_test", cumulativeClawMicro: 1_000_000, kind: "chargeback", source: "stripe", refId: "evt_cb" });
    check("chargeback clawed $1.00", cb.clawedMicro === 1_000_000, `${cb.clawedMicro}µ`);
    check("wallet is now negative", (await bal()) === 420_000 - 1_000_000, `${await bal()}µ`);

    const neg = (await getNegativeWallets(500)).find((w) => w.userId === USER);
    check("appears in getNegativeWallets", !!neg, "not found");
    check("negative balance + chargeback/refund counts correct", neg?.balanceMicro === -580_000 && neg?.chargebackCount === 1 && neg?.refundCount === 2, JSON.stringify(neg));

    const claws = await getClawbackEvents({ limit: 500 });
    const mine = claws.filter((c) => c.userId === USER);
    const cbRow = mine.find((c) => c.refId === "evt_cb");
    check("chargeback shows in queue, unreviewed", !!cbRow && cbRow.kind === "chargeback" && cbRow.reviewed === false, JSON.stringify(cbRow));
    check("refund rows also present (2)", mine.filter((c) => c.kind === "refund").length === 2, `${mine.filter((c) => c.kind === "refund").length}`);

    const counts = await getRiskCounts();
    check("risk counts: ≥1 negative wallet, ≥1 unreviewed (global)", counts.negativeWalletCount >= 1 && counts.unreviewedClawbacks >= 1, JSON.stringify(counts));

    await markClawbackReviewed({ source: "stripe", refId: "evt_cb", reviewedBy: "admin-test", note: "handled" });
    const after = (await getClawbackEvents({ limit: 500 })).find((c) => c.userId === USER && c.refId === "evt_cb");
    check("after markClawbackReviewed → reviewed=true", after?.reviewed === true && after?.reviewNote === "handled", JSON.stringify(after));

    // ── Concurrency A: cross-chat reserves serialize on the per-user lock ──────
    console.log("\nConcurrent reserves across different chats (no over-spend)");
    {
      const R = 100_000;
      const K = 3;
      const N = 8;
      await adjust({ userId: USER2, amountMicro: K * R, kind: "adjustment", source: "test", refId: "conc-seed" });
      check("seeded for exactly K turns", (await bal2(USER2)) === K * R, `${await bal2(USER2)}µ`);
      // Fire N concurrent reserves, each a DISTINCT chat — the gate locks the
      // wallet row by userId, so chatId is irrelevant to serialization.
      const results = await Promise.all(
        Array.from({ length: N }, (_, i) =>
          reserveForTurn({ userId: USER2, maxCostMicro: R, priceKnown: true, model: "gpt-4o-mini", chatId: `chat-${i}` })
        )
      );
      const granted = results.filter((r) => r.ok);
      const blocked = results.filter((r) => !r.ok);
      check(`exactly ${K} of ${N} cross-chat reserves granted`, granted.length === K, `granted=${granted.length} blocked=${blocked.length}`);
      check("the rest blocked with insufficient_credit", blocked.length === N - K && blocked.every((r) => !r.ok && r.reason === "insufficient_credit"));
      check("held total == K*R (never over-reserved)", (await heldMicro(USER2)) === K * R, `held=${await heldMicro(USER2)}`);
      const invA = await verifyBalanceInvariant(USER2);
      check("invariant holds during holds (reserves aren't ledger rows)", invA.ok, `cached=${invA.cached} summed=${invA.summed}`);
      // Release the granted holds; available returns to full.
      for (const r of granted) if (r.ok) await releaseReserve(USER2, r.reserveId);
      check("held total == 0 after release", (await heldMicro(USER2)) === 0);
      check("invariant still holds after release", (await verifyBalanceInvariant(USER2)).ok);
    }

    // ── Concurrency B: clawback racing an in-flight reserve (no lost update) ───
    console.log("\nClawback during an in-flight reserve (no lost update)");
    {
      // Reset USER2 to a clean positive balance.
      await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [USER2]);
      await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [USER2]);
      await pool.query("DELETE FROM wallet WHERE user_id=$1", [USER2]);
      const C = 200_000, A = 80_000, R0 = 100_000;
      let okAll = true;
      for (let i = 0; i < 5; i++) {
        const B = 1_000_000;
        await adjust({ userId: USER2, amountMicro: B, kind: "adjustment", source: "test", refId: `conc-b-seed-${i}` });
        const res = await reserveForTurn({ userId: USER2, maxCostMicro: R0, priceKnown: true, model: "gpt-4o-mini", chatId: "cb" });
        const reserveId = res.ok ? res.reserveId : "";
        // Clawback and settle race for the wallet lock.
        await Promise.all([
          clawbackForCharge({ userId: USER2, chargeId: `ch_conc_${i}`, cumulativeClawMicro: C, kind: "chargeback", source: "stripe", refId: `cevt_${i}` }),
          settleTurn({ userId: USER2, reserveId, actualCostMicro: A, cogs: NO_COGS }),
        ]);
        const got = await bal2(USER2);
        const want = B - C - A;
        const inv = await verifyBalanceInvariant(USER2);
        const held = await heldMicro(USER2);
        if (got !== want || !inv.ok || held !== 0) {
          okAll = false;
          check(`iteration ${i}: balance==B−C−A, no held, invariant`, false, `got=${got} want=${want} held=${held} inv=${inv.ok}`);
        }
        // Wipe between iterations so balances don't accumulate.
        await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [USER2]);
        await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [USER2]);
        await pool.query("DELETE FROM wallet WHERE user_id=$1", [USER2]);
      }
      check("5× clawback||settle race: balance==B−C−A, no held, invariant holds (no lost update)", okAll);

      // Sub-case: clawback drives the wallet negative, THEN settle still debits.
      const B2 = 100_000; // less than the clawback
      await adjust({ userId: USER2, amountMicro: B2, kind: "adjustment", source: "test", refId: "conc-neg-seed" });
      const res2 = await reserveForTurn({ userId: USER2, maxCostMicro: R0, priceKnown: true, model: "gpt-4o-mini", chatId: "cb2" });
      const rid2 = res2.ok ? res2.reserveId : "";
      await clawbackForCharge({ userId: USER2, chargeId: "ch_conc_neg", cumulativeClawMicro: 200_000, kind: "chargeback", source: "stripe", refId: "cevt_neg" });
      await settleTurn({ userId: USER2, reserveId: rid2, actualCostMicro: 80_000, cogs: NO_COGS });
      const negBal = await bal2(USER2);
      check("clawback+settle on thin balance → negative, bounded", negBal === 100_000 - 200_000 - 80_000, `${negBal}µ`);
      check("invariant holds even when negative", (await verifyBalanceInvariant(USER2)).ok);
    }

    // ── Summarizer: reserve-less debit() (no pre-flight hold) ──────────────────
    // The auto-summariser bills via debit() directly — no reserve/settle pair.
    // Must be idempotent on (source, refId), drop the balance by exactly the
    // amount, keep the invariant, and not lose updates under concurrency.
    console.log("\nSummarizer reserve-less debit");
    {
      const ledgerRow = async (source: string, refId: string) =>
        (await pool.query<{ amount_micro: string; kind: string }>(
          `SELECT amount_micro, kind FROM wallet_ledger WHERE user_id=$1 AND source=$2 AND ref_id=$3`,
          [USER3, source, refId]
        )).rows[0] ?? null;

      await adjust({ userId: USER3, amountMicro: 1_000_000, kind: "adjustment", source: "test", refId: "sum-seed" });
      check("seed balance = $1.00", (await bal2(USER3)) === 1_000_000, `${await bal2(USER3)}µ`);

      const d1 = await debit({ userId: USER3, amountMicro: 50_000, source: "summary", refId: "sum-1", cogs: NO_COGS, meta: { chatId: "c" } });
      check("reserve-less debit applied", d1.applied === true && d1.balanceMicro === 950_000, `${d1.balanceMicro}µ`);
      check("balance dropped by exactly $0.05", (await bal2(USER3)) === 950_000, `${await bal2(USER3)}µ`);
      const row = await ledgerRow("summary", "sum-1");
      check("debit ledger row written (kind=debit, −$0.05)", row?.kind === "debit" && Number(row?.amount_micro) === -50_000, JSON.stringify(row));
      check("invariant holds after reserve-less debit", (await verifyBalanceInvariant(USER3)).ok);

      // Idempotency: replaying (source, refId) is a no-op.
      const d2 = await debit({ userId: USER3, amountMicro: 50_000, source: "summary", refId: "sum-1", cogs: NO_COGS });
      check("replay same (source, refId) → not applied", d2.applied === false);
      check("balance unchanged after replay", (await bal2(USER3)) === 950_000, `${await bal2(USER3)}µ`);

      // Concurrency: N debits with DISTINCT refIds all apply (no lost updates).
      const N = 8, AMT = 10_000;
      const distinct = await Promise.all(
        Array.from({ length: N }, (_, i) => debit({ userId: USER3, amountMicro: AMT, source: "summary", refId: `sum-conc-${i}`, cogs: NO_COGS }))
      );
      check(`all ${N} distinct-refId debits applied`, distinct.every((d) => d.applied), `${distinct.filter((d) => d.applied).length}/${N}`);
      check("balance dropped by exactly N×$0.01 (no lost updates)", (await bal2(USER3)) === 950_000 - N * AMT, `${await bal2(USER3)}µ`);
      check("invariant holds after concurrent distinct debits", (await verifyBalanceInvariant(USER3)).ok);

      // Concurrency: N debits with the SAME refId → exactly one applies.
      const before = await bal2(USER3);
      const same = await Promise.all(
        Array.from({ length: N }, () => debit({ userId: USER3, amountMicro: AMT, source: "summary", refId: "sum-same", cogs: NO_COGS }))
      );
      check("exactly one of N same-refId debits applied", same.filter((d) => d.applied).length === 1, `${same.filter((d) => d.applied).length} applied`);
      check("balance dropped by exactly one $0.01 (idempotent under race)", (await bal2(USER3)) === before - AMT, `${await bal2(USER3)}µ`);
      check("invariant holds after concurrent same-refId debits", (await verifyBalanceInvariant(USER3)).ok);
    }

    // ── Negative-balance anomaly alert (applyLedger → wallet-went-negative) ─────
    // Every balance-reducing event that leaves the wallet in the RED must emit a
    // `[payment-anomaly] wallet-went-negative` alert so a negative wallet is never
    // silent and IS traceable (the alert payload is the trace). We assert against
    // the always-on console.error path (what production logs), captured here — this
    // also exercises the lazy import("../report-error") chain the alert relies on.
    console.log("\nNegative-balance anomaly alert");
    {
      const captured: string[] = [];
      const orig = console.error;
      console.error = (...args: unknown[]) => {
        captured.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
      };
      try {
        await adjust({ userId: USER4, amountMicro: 300_000, kind: "adjustment", source: "test", refId: "neg-seed" });
        // (a) balance-reducing but STAYS positive (300k → 200k) → must NOT alert.
        await debit({ userId: USER4, amountMicro: 100_000, source: "summary", refId: "neg-pos", cogs: NO_COGS, meta: { chatId: "c" } });
        // (b) chargeback CROSSES into negative (200k → −300k) → alert, crossedZero:true.
        await clawbackForCharge({ userId: USER4, chargeId: "ch_negalert", cumulativeClawMicro: 500_000, kind: "chargeback", source: "stripe", refId: "evt_negalert" });
        // (c) further negative adjust while ALREADY negative → alert, crossedZero:false.
        await adjust({ userId: USER4, amountMicro: -50_000, kind: "adjustment", source: "test", refId: "neg-deeper" });
        // The alert is fire-and-forget (lazy import + .then) — let it resolve.
        await new Promise((r) => setTimeout(r, 600));
      } finally {
        console.error = orig;
      }
      const anomalies = captured.filter((l) => l.includes("[payment-anomaly] wallet-went-negative"));
      const crossing = anomalies.find((l) => l.includes("evt_negalert"));
      const deeper = anomalies.find((l) => l.includes("neg-deeper"));
      check("crossing into negative emits the wallet-went-negative alert", !!crossing, JSON.stringify(anomalies));
      check("crossing alert carries crossedZero:true + the cause (chargeback/stripe)", !!crossing && crossing.includes('"crossedZero":true') && crossing.includes('"kind":"chargeback"') && crossing.includes('"newBalanceMicro":-300000'), crossing ?? "(no crossing alert)");
      check("a deeper debit while already negative alerts with crossedZero:false", !!deeper && deeper.includes('"crossedZero":false'), deeper ?? "(no deeper alert)");
      check("a balance-reducing event that STAYS positive does NOT alert", !anomalies.some((l) => l.includes('"refId":"neg-pos"')), JSON.stringify(anomalies));
      check("final balance is −$0.35 (300k −100k −500k −50k)", (await bal2(USER4)) === -350_000, `${await bal2(USER4)}µ`);
      check("invariant holds while negative", (await verifyBalanceInvariant(USER4)).ok);
    }

    // ── Item 11: COGS-base + baseCostEstimated persist through the ledger JSONB ──
    // The pure suite proves quoteBaseCostMicro's resolution; THIS proves the meta
    // it feeds actually round-trips through wallet_ledger.meta (JSONB) via the real
    // debit() — the same write the summary/extraction call sites use. We build the
    // meta EXACTLY as those sites do, for all three resolution branches, and read
    // it back from Postgres. Closes the "baseCostEstimated only in source, never
    // observed in a persisted row" gap.
    console.log("\nItem 11 — COGS base + baseCostEstimated persist in ledger meta");
    {
      await adjust({ userId: USER5, amountMicro: 1_000_000, kind: "adjustment", source: "test", refId: "bc-seed" });
      const P = 1000, C = 1000;
      // Read a ledger row's parsed meta back from the DB (JSONB → object).
      const metaOf = async (refId: string): Promise<Record<string, unknown> | null> =>
        (await pool.query<{ meta: Record<string, unknown> }>(
          `SELECT meta FROM wallet_ledger WHERE user_id=$1 AND source='extraction' AND ref_id=$2`,
          [USER5, refId]
        )).rows[0]?.meta ?? null;

      // Build meta the way chat-summarisation / entity-extraction do, then debit.
      const writeTurn = async (
        refId: string,
        base: { costMicro: number; priceKnown: boolean },
        realModel: string
      ) => {
        await debit({
          userId: USER5,
          amountMicro: 5_000,
          source: "extraction",
          refId,
          // The union IS the field under test now: cogsFromQuote maps
          // priceKnown → measured/estimated, and the seam writes the legacy keys.
          cogs: cogsFromQuote(base.costMicro, base.priceKnown),
          meta: {
            kind: "extraction",
            model: "char-fast",
            realModel,
            commissionPercent: 0,
          },
        });
      };

      // 1. Provider-reported cost → a QUOTE → baseCostEstimated MUST be false.
      const bProvider = quoteBaseCostMicro({ providerCostUsd: 0.05, backendCost: null, realModel: "gpt-4o", promptTokens: P, completionTokens: C });
      await writeTurn("bc-provider", bProvider, "gpt-4o");
      const mProvider = await metaOf("bc-provider");
      check("provider-cost turn persists baseCostEstimated=false + baseCostMicro=50000",
        mProvider?.baseCostEstimated === false && mProvider?.baseCostMicro === 50000, JSON.stringify(mProvider));

      // 2. Operator-declared catalog backend cost → a QUOTE → false, and the base
      //    equals the declared cost (NOT the misleading realModel via the table).
      const bCatalog = quoteBaseCostMicro({ providerCostUsd: null, backendCost: { inputPerMillion: 0.15, outputPerMillion: 0.6 }, realModel: "gpt-4o", promptTokens: P, completionTokens: C });
      await writeTurn("bc-catalog", bCatalog, "gpt-4o");
      const mCatalog = await metaOf("bc-catalog");
      check("catalog-cost turn persists baseCostEstimated=false + base from cost (750µ, not table 12500µ)",
        mCatalog?.baseCostEstimated === false && mCatalog?.baseCostMicro === 750, JSON.stringify(mCatalog));

      // 3. No provider cost, no catalog cost, off-table model → an ESTIMATE → true.
      const bEstimate = quoteBaseCostMicro({ providerCostUsd: null, backendCost: null, realModel: "some-unlisted-model-xyz", promptTokens: P, completionTokens: C });
      await writeTurn("bc-estimate", bEstimate, "some-unlisted-model-xyz");
      const mEstimate = await metaOf("bc-estimate");
      check("off-table turn persists baseCostEstimated=true (analytics marks it an estimate)",
        mEstimate?.baseCostEstimated === true && typeof mEstimate?.baseCostMicro === "number", JSON.stringify(mEstimate));

      // Cross-check the raw JSONB text so we KNOW it's stored as a boolean, not a string.
      const rawJson = await pool.query<{ v: string }>(
        `SELECT meta->>'baseCostEstimated' AS v FROM wallet_ledger WHERE user_id=$1 AND ref_id='bc-provider'`, [USER5]);
      check("baseCostEstimated stored as JSON boolean 'false' (round-trip typed)", rawJson.rows[0]?.v === "false", rawJson.rows[0]?.v);
    }

    // ── P3: the DebitCogs union at the debit seam ─────────────────────────────
    // One case per variant, asserted against Postgres — the type proves a producer
    // CHOSE, this proves the choice lands as the legacy wire keys the SQL reads:
    //   measured/estimated → baseCostMicro + baseCostEstimated (byte-for-byte the
    //                        shape every historical row and aggregate expects)
    //   none              → NO baseCostMicro, a `cogsNone` reason, and excluded
    //                        from pricedDebitPredicateSql — the one property that
    //                        keeps the analytics predicate and the type aligned.
    console.log("\nP3 — DebitCogs variants at the debit seam");
    {
      const { pricedDebitPredicateSql } = await import("../src/lib/billing/margin-sql.ts");
      await adjust({ userId: USER6, amountMicro: 1_000_000, kind: "adjustment", source: "test", refId: "cogs-seed" });
      const metaOf = async (refId: string): Promise<Record<string, unknown> | null> =>
        (await pool.query<{ meta: Record<string, unknown> }>(
          `SELECT meta FROM wallet_ledger WHERE user_id=$1 AND ref_id=$2`, [USER6, refId]
        )).rows[0]?.meta ?? null;
      /** Is this row inside the subset EVERY margin aggregate filters on? Runs the
       *  real predicate string, not a hand-copy of it. */
      const priced = async (refId: string): Promise<boolean> =>
        (await pool.query<{ n: string }>(
          `SELECT COUNT(*) AS n FROM wallet_ledger
            WHERE user_id=$1 AND ref_id=$2 AND ${pricedDebitPredicateSql()}`, [USER6, refId]
        )).rows[0]?.n === "1";

      // (a) measured
      const m = await debit({
        userId: USER6, amountMicro: 9_000, source: "inference", refId: "cogs-measured",
        cogs: { kind: "measured", baseCostMicro: 4_000 }, meta: { kind: "chat", model: "char-x" },
      });
      const mMeta = await metaOf("cogs-measured");
      check("measured debit applied", m.applied === true);
      check("measured → baseCostMicro + baseCostEstimated:false (the legacy wire keys)",
        mMeta?.baseCostMicro === 4_000 && mMeta?.baseCostEstimated === false && mMeta?.model === "char-x",
        JSON.stringify(mMeta));
      check("measured is INSIDE the priced-debit subset", await priced("cogs-measured"));

      // (b) estimated — same keys, the flag flips.
      await debit({
        userId: USER6, amountMicro: 9_000, source: "inference", refId: "cogs-estimated",
        cogs: { kind: "estimated", baseCostMicro: 4_000 }, meta: { kind: "chat", model: "char-x" },
      });
      const eMeta = await metaOf("cogs-estimated");
      check("estimated → baseCostMicro + baseCostEstimated:true",
        eMeta?.baseCostMicro === 4_000 && eMeta?.baseCostEstimated === true, JSON.stringify(eMeta));
      check("estimated is INSIDE the priced-debit subset", await priced("cogs-estimated"));

      // (c) none — inserts cleanly, records WHY, and stays out of the subset.
      const n = await debit({
        userId: USER6, amountMicro: 9_000, source: "inference", refId: "cogs-none",
        cogs: { kind: "none", reason: "no measured cost for this model" }, meta: { kind: "chat" },
      });
      const nMeta = await metaOf("cogs-none");
      check("none debit still inserts cleanly (the charge is real)", n.applied === true);
      check("none → no baseCostMicro, a cogsNone reason instead",
        nMeta !== null && !("baseCostMicro" in nMeta) && nMeta.cogsNone === "no measured cost for this model",
        JSON.stringify(nMeta));
      check("none is EXCLUDED from the priced-debit subset", (await priced("cogs-none")) === false);

      // (d) the runtime assertion: a "none" that smuggles baseCostMicro in via
      // meta would be counted as priced with a free COGS leg — must THROW, and
      // must not leave a row behind.
      let threw = "";
      try {
        await debit({
          userId: USER6, amountMicro: 9_000, source: "inference", refId: "cogs-smuggled",
          cogs: { kind: "none", reason: "smuggler" },
          meta: { baseCostMicro: 1_234 },
        });
      } catch (e) {
        threw = e instanceof Error ? e.message : String(e);
      }
      check('a "none" carrying baseCostMicro in meta throws', threw.includes("baseCostMicro"), threw || "(no throw)");
      check("…and wrote no ledger row", (await metaOf("cogs-smuggled")) === null);
    }

    // ── Negative-margin anomaly alert (applyLedger, audit F2) ──────────────────
    // A debit whose recorded provider COGS (meta.baseCostMicro) EXCEEDS the charge
    // means char paid upstream more than it billed — must emit
    // `[payment-anomaly] negative-margin` on the first occurrence, never silently
    // wait for someone to open the margin dashboard. Healthy and break-even
    // margins must stay quiet. Same console.error capture as wallet-went-negative.
    console.log("\nNegative-margin anomaly alert (audit F2)");
    {
      const captured: string[] = [];
      const orig = console.error;
      console.error = (...args: unknown[]) => {
        captured.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
      };
      try {
        // (a) charge 5000µ, COGS 8000µ → NEGATIVE margin → alert.
        await debit({
          userId: USER5, amountMicro: 5_000, source: "inference", refId: "nm-loss",
          cogs: { kind: "measured", baseCostMicro: 8_000 },
        });
        // (b) charge 5000µ, COGS 2000µ → healthy margin → no alert.
        await debit({
          userId: USER5, amountMicro: 5_000, source: "inference", refId: "nm-healthy",
          cogs: { kind: "measured", baseCostMicro: 2_000 },
        });
        // (c) charge 5000µ, COGS 5000µ → break-even → no alert (only NEGATIVE alerts).
        await debit({
          userId: USER5, amountMicro: 5_000, source: "inference", refId: "nm-even",
          cogs: { kind: "estimated", baseCostMicro: 5_000 },
        });
        // Fire-and-forget (lazy import + .then) — let it resolve.
        await new Promise((r) => setTimeout(r, 600));
      } finally {
        console.error = orig;
      }
      const margins = captured.filter((l) => l.includes("[payment-anomaly] negative-margin"));
      const loss = margins.find((l) => l.includes('"refId":"nm-loss"'));
      check("COGS > charge emits the negative-margin alert", !!loss, JSON.stringify(margins));
      check("alert carries charged/base/margin figures + baseCostEstimated",
        !!loss && loss.includes('"chargedMicro":5000') && loss.includes('"baseCostMicro":8000') && loss.includes('"marginMicro":-3000') && loss.includes('"baseCostEstimated":false'),
        loss ?? "(no loss alert)");
      check("healthy margin does NOT alert", !margins.some((l) => l.includes('"refId":"nm-healthy"')), JSON.stringify(margins));
      check("break-even margin does NOT alert", !margins.some((l) => l.includes('"refId":"nm-even"')), JSON.stringify(margins));
      check("invariant holds after margin-alert debits", (await verifyBalanceInvariant(USER5)).ok);
    }

    // ── Invariant ──────────────────────────────────────────────────────────────
    const inv = await pool.query<{ cached: string; summed: string }>(
      `SELECT balance_micro AS cached,
              (SELECT COALESCE(SUM(amount_micro),0) FROM wallet_ledger WHERE user_id=$1) AS summed
         FROM wallet WHERE user_id=$1`, [USER]);
    check("ledger invariant holds (cached == summed)", String(inv.rows[0]?.cached) === String(inv.rows[0]?.summed), JSON.stringify(inv.rows[0]));
  } finally {
    await cleanup();
    await pool.end().catch(() => {});
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("wallet test harness error:", e);
  process.exit(2);
});
