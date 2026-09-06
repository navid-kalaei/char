// Property-based invariant tests for the wallet (§7.4 of docs/roadmap/engineering/testing-strategy.md).
// fast-check generates thousands of random operation sequences and asserts the
// money invariants that must ALWAYS hold — the cases hand-written tests never
// thought of. Runs against the REAL dev Postgres (the wallet's SELECT … FOR
// UPDATE / ledger math can't be faked), with a throwaway user wiped before each
// generated sequence so runs never bleed into one another.
//
//   node --import ./scripts/ts-register.mjs scripts/billing-invariants-tests.ts
//
// Skips LOUDLY (exit 0) when the DB isn't reachable, like the other DB suites.
//
// Run cadence (§7.5):
//   • per-PR (CI database job): fixed seed + ~500 runs → deterministic + fast.
//   • nightly: BILLING_FC_RUNS=<high> + a varying BILLING_FC_SEED → keeps finding
//     new sequences.
//
// The five invariants (§7.4):
//   1. wallet.balance_micro == SUM(wallet_ledger.amount_micro) — always.
//   2. A granted reserve never drives AVAILABLE balance negative (granted iff
//      availableBefore >= maxCost); only admin `adjust` may push the balance < 0.
//   3. clawbackForCharge never over-claws a charge across any ordering/duplication
//      of refund + dispute events (total clawed <= the charge, == max cumulative).
//   4. Reserve (ceil) >= settle (round) for the same turn — never under-reserved.
//   5. Replaying any (source, refId) is a no-op.
//
// Plus a non-property sweep (D): verifyAllBalanceInvariants — the instance-wide
// form of invariant 1, run daily by `npm run billing:integrity` and by the admin
// integrity panel — actually DETECTS a drifted balance cache, and stays quiet on
// a clean one.

import fc from "fast-check";
import pg from "pg";
import { ensureDatabaseUrl } from "./test-support.ts";

// pgPool (lib/auth/db) reads process.env.DATABASE_URL AT IMPORT — set it from
// .env.local BEFORE the dynamic import of the wallet module below.
ensureDatabaseUrl();

const USER = "billing-invariants-user";
// Per-PR uses a fixed seed (deterministic); nightly passes a varying BILLING_FC_SEED.
const SEED = Number(process.env.BILLING_FC_SEED ?? 0x5eed_b117);
const RUNS = Number(process.env.BILLING_FC_RUNS ?? 500);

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
  console.log(`\nWallet property-based invariants (fast-check: seed=${SEED}, runs=${RUNS})`);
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
    credit, debit, adjust, clawbackForCharge,
    reserveForTurn, settleTurn, releaseReserve,
    getBalance, verifyBalanceInvariant, verifyAllBalanceInvariants,
  } = await import("../src/lib/billing/wallet.ts");
  // Ledger-invariant mechanics — no provider spend behind these debits.
  const NO_COGS = { kind: "none", reason: "invariant property-test debit" } as const;
  const { quoteMaxFromPriceMicro, quoteFromTokensPriceMicro, quoteMaxMicro, quoteFromTokensMicro } =
    await import("../src/lib/billing/usage-pricing.ts");
  const { RESERVE_PAD: PAD_FROM_PRICING } = await import("../src/lib/billing/usage-pricing.ts");
  const { costPlusChargeMicro, reserveCeilingMicro } = await import("../src/lib/billing/cost-plus.ts");
  const { MARGIN_TARGET, PRICE_CEILING_FACTOR } = await import("../src/lib/billing/margin-policy.ts");

  const wipe = async () => {
    await pool.query("DELETE FROM wallet_ledger WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet_reserve WHERE user_id=$1", [USER]);
    await pool.query("DELETE FROM wallet WHERE user_id=$1", [USER]);
  };

  // A small assert that throws a labelled error fast-check will shrink + report.
  // `asserts cond` so a must() also NARROWS the thing it checked — otherwise
  // every guarded value has to be re-checked (or `!`-asserted) right after.
  const must: (cond: unknown, msg: string) => asserts cond = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };

  try {
    // ── Property A — random op sequence: invariants 1, 2, 5 ────────────────────
    // Ops over credit/debit/adjustment/reserve/settle/release. credit/debit/adjust
    // share a single `source` so a reused refId collides → exercises idempotency.
    console.log("\nProperty A — random credit/debit/adjust/reserve/settle/release sequence");
    const ledgerOp = fc.record({
      kind: fc.constantFrom("credit", "debit", "adjust"),
      amount: fc.integer({ min: -1_000_000, max: 1_000_000 }),
      ref: fc.integer({ min: 0, max: 7 }),
    });
    const reserveOp = fc.record({ kind: fc.constant("reserve"), maxCost: fc.integer({ min: 1, max: 500_000 }) });
    const settleOp = fc.record({ kind: fc.constant("settle"), which: fc.integer({ min: 0, max: 3 }), pct: fc.integer({ min: 0, max: 100 }) });
    const releaseOp = fc.record({ kind: fc.constant("release"), which: fc.integer({ min: 0, max: 3 }) });
    const opArb = fc.oneof(ledgerOp, reserveOp, settleOp, releaseOp);

    try {
      await fc.assert(
        fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 14 }), async (ops) => {
          await wipe();
          let model = 0; // expected balance_micro (ledger sum)
          const applied = new Set<string>(); // (source|refId) already written
          const open: { id: string; maxCost: number }[] = [];

          for (const op of ops) {
            if (op.kind === "credit" || op.kind === "debit" || op.kind === "adjust") {
              // credit (top-up) and debit (spend) are unsigned magnitudes; only
              // `adjust` is signed (it alone may drive the balance negative).
              const amt = op.kind === "adjust" ? op.amount : Math.abs(op.amount) + 1;
              const refId = `r${op.ref}`;
              const key = `prop|${refId}`;
              const seen = applied.has(key);
              let res: { applied: boolean };
              if (op.kind === "credit") res = await credit({ userId: USER, amountMicro: amt, source: "prop", refId });
              else if (op.kind === "debit") res = await debit({ userId: USER, amountMicro: amt, source: "prop", refId, cogs: NO_COGS });
              else res = await adjust({ userId: USER, amountMicro: amt, kind: "adjustment", source: "prop", refId });

              if (seen) {
                must(res.applied === false, `inv5: replay (${key}) should be a no-op, got applied=${res.applied}`);
              } else {
                must(res.applied === true, `ledger op (${key}) should apply, got applied=${res.applied}`);
                applied.add(key);
                model += op.kind === "debit" ? -amt : amt;
              }
            } else if (op.kind === "reserve") {
              const availBefore = (await getBalance(USER)).availableMicro;
              const r = await reserveForTurn({ userId: USER, maxCostMicro: op.maxCost, priceKnown: true, model: "prop-model", chatId: "c" });
              const shouldGrant = availBefore >= op.maxCost;
              must(r.ok === shouldGrant, `inv2: grant=${r.ok} but availableBefore=${availBefore} maxCost=${op.maxCost}`);
              if (r.ok) {
                open.push({ id: r.reserveId, maxCost: op.maxCost });
                const availAfter = (await getBalance(USER)).availableMicro;
                must(availAfter >= 0, `inv2: reserve drove available negative (${availAfter})`);
                must(availAfter === availBefore - op.maxCost, `reserve hold accounting off: ${availAfter} != ${availBefore - op.maxCost}`);
              } else {
                must(r.reason === "insufficient_credit", `unexpected refuse reason ${r.reason}`);
              }
            } else if (op.kind === "settle") {
              if (open.length) {
                const taken = open.splice(op.which % open.length, 1)[0];
                must(taken, "settle: spliced an empty slot from a non-empty list");
                const { id, maxCost } = taken;
                const actual = Math.floor((maxCost * op.pct) / 100); // <= maxCost (inv4 at row level)
                const s1 = await settleTurn({ userId: USER, reserveId: id, actualCostMicro: actual, cogs: NO_COGS });
                must(s1.debited === actual > 0, `settle debited=${s1.debited} for actual=${actual}`);
                if (actual > 0) model -= actual;
                const s2 = await settleTurn({ userId: USER, reserveId: id, actualCostMicro: actual, cogs: NO_COGS });
                must(s2.debited === false, `inv5: re-settle should be a no-op`);
              }
            } else if (op.kind === "release") {
              if (open.length) {
                const taken = open.splice(op.which % open.length, 1)[0];
                must(taken, "release: spliced an empty slot from a non-empty list");
                const { id } = taken;
                await releaseReserve(USER, id);
                await releaseReserve(USER, id); // inv5: idempotent
              }
            }

            // Invariants asserted after EVERY op.
            const inv = await verifyBalanceInvariant(USER);
            must(inv.ok, `inv1: balance != SUM(ledger) — cached=${inv.cached} summed=${inv.summed}`);
            const bal = (await getBalance(USER)).balanceMicro;
            must(bal === model, `balance model mismatch: db=${bal} model=${model}`);
          }
          return true;
        }),
        { numRuns: RUNS, seed: SEED, endOnFailure: true }
      );
      check("invariants 1/2/5 hold over all random op sequences", true);
    } catch (e) {
      check("invariants 1/2/5 hold over all random op sequences", false, (e as Error).message);
    }

    // ── Property B — per-charge clawback never over-claws: invariant 3 ──────────
    // Credit a "charge", then fire a random sequence of refund/dispute clawbacks
    // (cumulative amounts in [0, charge], with duplicate/reordered event ids).
    console.log("\nProperty B — clawbackForCharge never over-claws (any order/duplication)");
    const claimArb = fc.record({
      charge: fc.integer({ min: 1_000, max: 1_000_000 }),
      events: fc.array(
        fc.record({
          id: fc.integer({ min: 0, max: 5 }),
          kind: fc.constantFrom("refund", "chargeback"),
          pct: fc.integer({ min: 0, max: 100 }),
        }),
        { minLength: 1, maxLength: 8 }
      ),
    });

    try {
      await fc.assert(
        fc.asyncProperty(claimArb, async ({ charge, events }) => {
          await wipe();
          await credit({ userId: USER, amountMicro: charge, source: "charge-src", refId: "charge-1" });
          const chargeId = "ch_prop";
          let prior = 0; // model: total clawed so far for this charge
          // A refId only becomes idempotent-protected once it ACTUALLY wrote a
          // ledger row (delta > 0). A call that claws 0 (delta <= 0) writes
          // nothing, so the same refId can still claw later.
          const wroteRow = new Set<string>();

          for (const ev of events) {
            const refId = `evt${ev.id}`;
            const cumulative = Math.floor((charge * ev.pct) / 100);
            const delta = wroteRow.has(refId) ? 0 : Math.max(0, cumulative - prior);
            const res = await clawbackForCharge({
              userId: USER,
              chargeId,
              cumulativeClawMicro: cumulative,
              kind: ev.kind,
              source: "stripe-claw",
              refId,
            });
            must(res.clawedMicro === delta, `clawed=${res.clawedMicro} expected delta=${delta} (hadRow=${wroteRow.has(refId)} cum=${cumulative} prior=${prior})`);
            must(res.applied === delta > 0, `applied=${res.applied} for delta=${delta}`);
            if (delta > 0) {
              wroteRow.add(refId);
              prior += delta;
            }
            must(prior <= charge, `inv3: over-clawed ${prior} > charge ${charge}`);
          }

          // Total clawed == max cumulative among first-seen events; balance reflects it.
          const bal = (await getBalance(USER)).balanceMicro;
          must(bal === charge - prior, `balance ${bal} != charge-clawed ${charge - prior}`);
          must((await verifyBalanceInvariant(USER)).ok, `inv1 broke during clawback`);
          must(prior <= charge, `inv3: total clawed ${prior} exceeds charge ${charge}`);
          return true;
        }),
        { numRuns: RUNS, seed: SEED, endOnFailure: true }
      );
      check("invariant 3 holds: clawback never exceeds the charge, any order/dup", true);
    } catch (e) {
      check("invariant 3 holds: clawback never exceeds the charge, any order/dup", false, (e as Error).message);
    }

    // ── Property C — reserve (ceil) >= settle (round): invariant 4 ──────────────
    // Pure pricing math (no DB). Two guarantees:
    //  (1) rounding monotonicity — for the SAME prompt, the ceil-reserve covers the
    //      round-settle when actual completion <= the reserved cap; AND
    //  (2) estimate-vs-actual coverage — production reserves ceil(estimate × PAD)
    //      but settles the provider's REAL prompt count, which can EXCEED the raw
    //      estimate (the F1 bug). As long as the real count is within the pad, the
    //      padded reserve must still cover. (Tokenizer accuracy itself is covered by
    //      billing-reserve-estimate-tests.ts; this locks the pricing-level math.)
    console.log("\nProperty C — reserve ceiling >= settled actual (pure pricing)");
    const RESERVE_PAD = PAD_FROM_PRICING; // ONE constant (usage-pricing.ts)
    const priceArb = fc.record({
      inHundredths: fc.integer({ min: 0, max: 10_000 }), // $/M input, in 1/100
      outHundredths: fc.integer({ min: 0, max: 10_000 }),
      prompt: fc.integer({ min: 0, max: 200_000 }),
      maxComp: fc.integer({ min: 0, max: 64_000 }),
      compPct: fc.integer({ min: 0, max: 100 }),
      driftPct: fc.integer({ min: 0, max: 30 }), // real prompt up to +30% over the estimate (within the pad)
      compDriftPct: fc.integer({ min: 0, max: 30 }), // provider bills up to +30% MORE completion than the cap
      knownModel: fc.constantFrom("gpt-4o-mini", "claude-3-5-sonnet", "unknown-xyz"),
    });
    try {
      fc.assert(
        fc.property(priceArb, ({ inHundredths, outHundredths, prompt, maxComp, compPct, driftPct, compDriftPct, knownModel }) => {
          const price = { inputPerMillion: inHundredths / 100, outputPerMillion: outHundredths / 100 };
          const actualComp = Math.floor((maxComp * compPct) / 100); // <= maxComp
          // (1) Branded path, same prompt — the live managed charge basis.
          const reserve = quoteMaxFromPriceMicro(price, prompt, maxComp).costMicro;
          const settle = quoteFromTokensPriceMicro(price, prompt, actualComp).costMicro;
          must(reserve >= settle, `inv4 branded: reserve ${reserve} < settle ${settle}`);
          // Non-branded table path (commission 0) — same monotonicity must hold.
          const reserveT = quoteMaxMicro(knownModel, prompt, maxComp, 0).costMicro;
          const settleT = quoteFromTokensMicro(knownModel, prompt, actualComp, 0).costMicro;
          must(reserveT >= settleT, `inv4 table: reserve ${reserveT} < settle ${settleT}`);
          // (2) Estimate-vs-actual: reserve = ceil(quote(estimate) × PAD) applied to
          // the WHOLE estimate; settle from a real prompt AND a completion that may
          // EXCEED the cap, each up to +PAD (the provider counts both sides itself —
          // confirmed on a real turn: 298 completion billed for a 256 cap). The
          // total-padded reserve must cover both drifts together.
          const actualPrompt = Math.floor(prompt * (1 + driftPct / 100));
          const overComp = Math.floor(maxComp * (1 + compDriftPct / 100));
          const paddedReserve = Math.ceil(quoteMaxFromPriceMicro(price, prompt, maxComp).costMicro * RESERVE_PAD);
          const driftedSettle = quoteFromTokensPriceMicro(price, actualPrompt, overComp).costMicro;
          must(paddedReserve >= driftedSettle, `inv4 pad: reserve ${paddedReserve} < settle ${driftedSettle} (prompt ${prompt}→${actualPrompt}, comp ${maxComp}→${overComp})`);
          // (3) COST-PLUS (2026-09-06): the hold is the padded reserve × the
          // ceiling factor; the charge is provider cost × MARGIN_TARGET clamped
          // at estimate × factor. A host under max_price bills ≤ tokens ×
          // max_price, and max_price × MARGIN_TARGET == price × factor, so with
          // the same token drift the ceiling hold must cover the charge.
          const maxPrice = { prompt: (price.inputPerMillion / MARGIN_TARGET) * PRICE_CEILING_FACTOR, completion: (price.outputPerMillion / MARGIN_TARGET) * PRICE_CEILING_FACTOR };
          const billedUsd = (actualPrompt * maxPrice.prompt + overComp * maxPrice.completion) / 1e6;
          const ceilingHold = reserveCeilingMicro(price, prompt, maxComp);
          const costPlus = costPlusChargeMicro({ providerCostUsd: billedUsd, price, promptTokens: actualPrompt, completionTokens: overComp });
          must(ceilingHold >= costPlus.costMicro, `inv4 cost-plus: hold ${ceilingHold} < charge ${costPlus.costMicro} (${costPlus.basis}; prompt ${prompt}→${actualPrompt}, comp ${maxComp}→${overComp})`);
          return true;
        }),
        { numRuns: RUNS, seed: SEED, endOnFailure: true }
      );
      check("invariant 4 holds: reserve ceiling >= settled actual (incl. estimate drift within pad)", true);
    } catch (e) {
      check("invariant 4 holds: reserve ceiling >= settled actual (incl. estimate drift within pad)", false, (e as Error).message);
    }

    // ── Sweep D — verifyAllBalanceInvariants DETECTS invariant-1 drift ─────────
    // The properties above prove the wallet API never breaks invariant 1. This
    // proves the instance-wide CHECK would actually catch it if something ever
    // did (a balance write that escaped applyLedger's transaction) — a detector
    // that can't detect is worse than none. So: corrupt one wallet's cache behind
    // the wallet API's back, and assert the sweep names it. Also asserts the clean
    // set is EMPTY, i.e. the check doesn't cry drift on a healthy instance.
    console.log("\nSweep D — verifyAllBalanceInvariants catches a drifted balance cache");
    {
      await wipe();
      await credit({ userId: USER, amountMicro: 250_000, source: "integrity", refId: "seed" });

      const clean = await verifyAllBalanceInvariants();
      check("clean instance → drifted: []", clean.drifted.length === 0, JSON.stringify(clean.drifted));
      check("clean instance → checked counts the wallet", clean.checked >= 1, `checked=${clean.checked}`);

      // The deliberate corruption: +1µUSD straight onto the cache, no ledger row.
      // This is exactly the shape of the bug the invariant exists to catch.
      await pool.query("UPDATE wallet SET balance_micro = balance_micro + 1 WHERE user_id=$1", [USER]);

      const dirty = await verifyAllBalanceInvariants();
      const row = dirty.drifted.find((d) => d.userId === USER);
      check("drifted wallet is reported", row !== undefined, `drifted=${JSON.stringify(dirty.drifted)}`);
      check(
        "reported cached/summed are the real values (cache 1µUSD ahead of the ledger)",
        row?.cached === 250_001 && row?.summed === 250_000,
        `cached=${row?.cached} summed=${row?.summed}`
      );
      check(
        "the sweep and the per-user check agree",
        (await verifyBalanceInvariant(USER)).ok === false,
        "verifyBalanceInvariant still reports ok on a drifted wallet"
      );
      check(
        "checked still counts every wallet (drift doesn't shrink coverage)",
        dirty.checked === clean.checked,
        `${dirty.checked} != ${clean.checked}`
      );

      // Repair → the sweep must go quiet again (no sticky/false-positive state).
      await pool.query("UPDATE wallet SET balance_micro = balance_micro - 1 WHERE user_id=$1", [USER]);
      const repaired = await verifyAllBalanceInvariants();
      check(
        "repaired instance → drifted: [] again",
        repaired.drifted.length === 0,
        JSON.stringify(repaired.drifted)
      );
    }

    // ── Sweep E — the DAILY loop's own scan wrapper (runBalanceIntegrityScan) ──
    // Sweep D proved the underlying check. This proves the code the daily
    // in-process loop actually runs (startBalanceIntegrityLoop → the exported
    // runBalanceIntegrityScan): it catches the same drift end-to-end, stays quiet
    // on a clean wallet, and its fleet advisory-lock makes a SECOND concurrent
    // instance SKIP — so two replicas never double-scan/double-alert. This is what
    // "the daily tick works" means, minus the 24h wait; the scheduler around the
    // scan (setTimeout warmup + setInterval) is trivial glue not worth a timed test.
    console.log("\nSweep E — the daily loop's scan (runBalanceIntegrityScan) end-to-end");
    {
      const { runBalanceIntegrityScan, INTEGRITY_LOCK_KEY } = await import(
        "../src/instrumentation-node.ts"
      );

      await wipe();
      await credit({ userId: USER, amountMicro: 250_000, source: "integrity", refId: "seed" });

      // Clean wallet → the loop's scan runs (acquires the lock) and reports 0 drift.
      const cleanScan = await runBalanceIntegrityScan();
      check(
        "loop scan runs on a clean instance (acquires lock, drifted=0)",
        "checked" in cleanScan && cleanScan.checked >= 1 && cleanScan.drifted === 0,
        JSON.stringify(cleanScan)
      );

      // Corrupt the cache behind the wallet API's back — the same +1µUSD as Sweep D.
      await pool.query("UPDATE wallet SET balance_micro = balance_micro + 1 WHERE user_id=$1", [USER]);

      // The loop's scan must catch it — the tick firing and finding real money drift.
      const dirtyScan = await runBalanceIntegrityScan();
      check(
        "loop scan catches the drifted wallet (drifted >= 1)",
        "checked" in dirtyScan && dirtyScan.drifted >= 1,
        JSON.stringify(dirtyScan)
      );

      // Fleet safety: hold the SAME advisory key on a separate session and assert a
      // concurrent scan SKIPS rather than double-scanning. A dedicated client keeps
      // the lock on one session (a pooled query could land on any connection).
      const lockClient = await pool.connect();
      try {
        await lockClient.query("SELECT pg_advisory_lock($1)", [INTEGRITY_LOCK_KEY]);
        const skipped = await runBalanceIntegrityScan();
        check(
          "a second concurrent scan SKIPS while the advisory lock is held",
          "skipped" in skipped && skipped.skipped === true,
          JSON.stringify(skipped)
        );
      } finally {
        await lockClient.query("SELECT pg_advisory_unlock($1)", [INTEGRITY_LOCK_KEY]).catch(() => {});
        lockClient.release();
      }

      // Once released, the scan runs again — the lock wasn't left stuck.
      const afterRelease = await runBalanceIntegrityScan();
      check("loop scan re-acquires the lock after release", "checked" in afterRelease, JSON.stringify(afterRelease));

      // Repair → the loop's scan goes quiet again (no sticky drift state).
      await pool.query("UPDATE wallet SET balance_micro = balance_micro - 1 WHERE user_id=$1", [USER]);
      const repairedScan = await runBalanceIntegrityScan();
      check(
        "repaired wallet → loop scan reports drifted=0",
        "checked" in repairedScan && repairedScan.drifted === 0,
        JSON.stringify(repairedScan)
      );
    }
  } finally {
    await wipe();
    await pool.end().catch(() => {});
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("invariants test harness error:", e);
  process.exit(2);
});
