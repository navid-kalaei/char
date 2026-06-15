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

// pgPool in lib/auth/db reads process.env.DATABASE_URL AT IMPORT — set it from
// .env.local BEFORE importing the wallet module (hence the dynamic import below).
if (!process.env.DATABASE_URL) {
  try {
    const raw = readFileSync(".env.local", "utf8");
    const m = raw.match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, "");
  } catch {
    /* ignore */
  }
}

const USER = "audit-wallet-test-user";
const USER2 = "audit-wallet-conc-user"; // isolated user for the concurrency sections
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
    reserveForTurn, settleTurn, releaseReserve, clawbackForCharge, getBalance, adjust,
    getNegativeWallets, getClawbackEvents, getRiskCounts, markClawbackReviewed,
    verifyBalanceInvariant,
  } = await import("../src/lib/billing/wallet.ts");
  const { ensureBillingTables } = await import("../src/lib/billing/db.ts");
  await ensureBillingTables(); // create tables before cleanup touches them

  const cleanup = async () => {
    for (const u of [USER, USER2]) {
      await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [u]);
      await pool.query("DELETE FROM wallet WHERE user_id=$1", [u]);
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

    const s1 = await settleTurn({ userId: USER, reserveId, actualCostMicro: 80_000 });
    check("settle debits a SWEPT reserve (was a no-op before the fix)", s1.debited === true);
    check("balance debited by exactly $0.08", (await bal()) === 920_000, `${await bal()}µ`);

    const s2 = await settleTurn({ userId: USER, reserveId, actualCostMicro: 80_000 });
    check("re-settle is idempotent (no double-debit)", s2.debited === false);
    check("balance unchanged after replay", (await bal()) === 920_000, `${await bal()}µ`);

    // ── Released reserve is never charged ──────────────────────────────────────
    console.log("\nReleased reserve is never charged");
    const r2 = await reserveForTurn({ userId: USER, maxCostMicro: 100_000, priceKnown: true, model: "gpt-4o-mini", chatId: "c" });
    const r2id = r2.ok ? r2.reserveId : "";
    await releaseReserve(USER, r2id);
    const s3 = await settleTurn({ userId: USER, reserveId: r2id, actualCostMicro: 50_000 });
    check("settle after release does NOT debit", s3.debited === false);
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
          settleTurn({ userId: USER2, reserveId, actualCostMicro: A }),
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
      await settleTurn({ userId: USER2, reserveId: rid2, actualCostMicro: 80_000 });
      const negBal = await bal2(USER2);
      check("clawback+settle on thin balance → negative, bounded", negBal === 100_000 - 200_000 - 80_000, `${negBal}µ`);
      check("invariant holds even when negative", (await verifyBalanceInvariant(USER2)).ok);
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
