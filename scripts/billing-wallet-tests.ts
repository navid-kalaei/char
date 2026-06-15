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

  const { reserveForTurn, settleTurn, releaseReserve, clawbackForCharge, getBalance, adjust } =
    await import("../src/lib/billing/wallet.ts");

  const cleanup = async () => {
    await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet WHERE user_id=$1", [USER]);
  };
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
