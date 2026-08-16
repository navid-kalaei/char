// DB-level tests for reconcileUnsettledReserves + recordSettleInputs — the sweep
// that closes the fire-and-forget settle revenue hole (Priority 4). Runs against
// the dev Postgres with a UNIQUE per-run user id (so concurrent runs can't
// collide — cf. CODE-QUALITY-ASSESSMENT test-reliability note) and cleans up.
//
//   node scripts/billing-reconcile-tests.ts      (needs DATABASE_URL / .env.local + DB up)
//
// Skips LOUDLY (exit 0) if the DB isn't reachable, so `npm run test:billing`
// stays green on a machine without the local Postgres running.

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";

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

// Unique per run → two concurrent runs (or a stray leftover) never collide.
const USER = `reconcile-test-${randomUUID()}`;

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
  console.log("\nWallet reconcile DB tests");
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
    reserveForTurn, settleTurn, recordSettleInputs, reconcileUnsettledReserves,
    adjust, getBalance, verifyBalanceInvariant,
  } = await import("../src/lib/billing/wallet.ts");
  // Reserve/sweep mechanics — no provider spend behind these settles.
  const NO_COGS = { kind: "none", reason: "reconcile test settle" } as const;
  // Tables are owned by the boot-time migrator (migrations own the schema).

  const cleanup = async () => {
    await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet WHERE user_id=$1", [USER]);
  };
  const bal = async () => (await getBalance(USER)).balanceMicro;
  // Backdate a reserve's created_at to simulate age (the sweep filters by it).
  const age = (id: string, mins: number) =>
    pool.query(`UPDATE wallet_reserve SET created_at = now() - make_interval(mins => $2) WHERE id=$1`, [id, mins]);
  const statusOf = async (id: string) =>
    (await pool.query<{ status: string; settled_at: string | null }>(
      `SELECT status, settled_at FROM wallet_reserve WHERE id=$1`, [id])).rows[0];
  const reserve = async (max = 100_000) => {
    const r = await reserveForTurn({ userId: USER, maxCostMicro: max, priceKnown: true, model: "gpt-4o-mini", chatId: "c" });
    return r.ok ? r.reserveId : "";
  };

  try {
    await cleanup();
    await adjust({ userId: USER, amountMicro: 1_000_000, kind: "adjustment", source: "test", refId: "seed" });
    check("seed balance = $1.00", (await bal()) === 1_000_000, `${await bal()}µ`);

    // ── 1. Leaked-then-reconciled: anchor recorded, settle never ran ───────────
    console.log("\nLeaked turn (anchor recorded, settle never debited) → reconciled");
    {
      const id = await reserve();
      await recordSettleInputs({ userId: USER, reserveId: id, actualCostMicro: 80_000, cogs: NO_COGS, meta: { model: "m" } });
      await age(id, 30); // older than the 15m grace
      const r = await reconcileUnsettledReserves({ graceMinutes: 15, abandonMinutes: 60 });
      check("reconciled === 1", r.reconciled === 1, JSON.stringify(r));
      check("debitedMicro === 80_000", r.debitedMicro === 80_000, `${r.debitedMicro}µ`);
      check("balance debited by exactly $0.08", (await bal()) === 920_000, `${await bal()}µ`);
      const s = await statusOf(id);
      check("reserve now settled", s?.status === "settled" && s.settled_at !== null, JSON.stringify(s));

      // ── 2. Idempotent sweep: a second run debits nothing ─────────────────────
      const r2 = await reconcileUnsettledReserves({ graceMinutes: 15, abandonMinutes: 60 });
      check("second sweep reconciles nothing", r2.reconciled === 0 && r2.debitedMicro === 0, JSON.stringify(r2));
      check("balance unchanged after replay", (await bal()) === 920_000, `${await bal()}µ`);
    }

    // ── 3. A swept (expired) hold with an anchor still reconciles ──────────────
    console.log("\nExpired (TTL-swept) hold with anchor still reconciles");
    {
      const id = await reserve();
      await recordSettleInputs({ userId: USER, reserveId: id, actualCostMicro: 20_000, cogs: NO_COGS });
      await pool.query("UPDATE wallet_reserve SET status='expired' WHERE id=$1", [id]);
      await age(id, 30);
      const r = await reconcileUnsettledReserves({ graceMinutes: 15, abandonMinutes: 60 });
      check("expired+anchored reserve reconciled", r.reconciled === 1 && r.debitedMicro === 20_000, JSON.stringify(r));
      check("balance now $0.90", (await bal()) === 900_000, `${await bal()}µ`);
    }

    // ── 4. Real settle already ran → sweep is a no-op (no double-charge) ───────
    console.log("\nReal in-process settle already ran → not re-charged");
    {
      const id = await reserve();
      await recordSettleInputs({ userId: USER, reserveId: id, actualCostMicro: 50_000, cogs: NO_COGS });
      await settleTurn({ userId: USER, reserveId: id, actualCostMicro: 50_000, cogs: NO_COGS }); // the happy path
      check("balance after real settle = $0.85", (await bal()) === 850_000, `${await bal()}µ`);
      await age(id, 30);
      const r = await reconcileUnsettledReserves({ graceMinutes: 15, abandonMinutes: 60 });
      check("settled reserve is excluded (settled_at NOT NULL)", r.reconciled === 0, JSON.stringify(r));
      check("balance still $0.85 (no double-charge)", (await bal()) === 850_000, `${await bal()}µ`);
    }

    // ── 5. No-output hold past the abandon window → released, never charged ────
    console.log("\nUn-metered hold past abandon window → released");
    {
      const id = await reserve();
      // No recordSettleInputs → actual_cost_micro stays NULL.
      await age(id, 90); // older than the 60m abandon window
      const r = await reconcileUnsettledReserves({ graceMinutes: 15, abandonMinutes: 60 });
      check("abandoned === 1, debited nothing", r.abandoned === 1 && r.debitedMicro === 0, JSON.stringify(r));
      check("balance unchanged ($0.85)", (await bal()) === 850_000, `${await bal()}µ`);
      const s = await statusOf(id);
      check("reserve released (cleared from the sweep)", s?.status === "released" && s.settled_at !== null, JSON.stringify(s));
    }

    // ── 6. In-between window (past grace, before abandon, no anchor) → untouched
    console.log("\nUn-metered hold inside [grace, abandon) → left for a later tick");
    {
      const id = await reserve();
      await age(id, 30); // > 15m grace, < 60m abandon
      const r = await reconcileUnsettledReserves({ graceMinutes: 15, abandonMinutes: 60 });
      check("neither reconciled nor abandoned", r.reconciled === 0 && r.abandoned === 0, JSON.stringify(r));
      const s = await statusOf(id);
      check("reserve still held (might still get metered)", s?.status === "held", JSON.stringify(s));
      await pool.query("UPDATE wallet_reserve SET status='released', settled_at=now() WHERE id=$1", [id]); // tidy
    }

    // ── 7. Fresh hold inside the grace window → never touched ──────────────────
    console.log("\nFresh hold inside the grace window → never swept");
    {
      const id = await reserve();
      await recordSettleInputs({ userId: USER, reserveId: id, actualCostMicro: 70_000, cogs: NO_COGS });
      // created_at is ~now → inside the 15m grace.
      const r = await reconcileUnsettledReserves({ graceMinutes: 15, abandonMinutes: 60 });
      check("fresh in-flight turn not swept out from under itself", r.scanned === 0, JSON.stringify(r));
      check("balance untouched ($0.85)", (await bal()) === 850_000, `${await bal()}µ`);
    }

    check("ledger invariant holds (cached == summed)", (await verifyBalanceInvariant(USER)).ok);
  } finally {
    await cleanup();
    await pool.end().catch(() => {});
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("reconcile test harness error:", e);
  process.exit(2);
});
