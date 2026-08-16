// Realized-margin sweep — the DB half (margin-integrity-plan.md §4 P1).
//
// The threshold logic is unit-tested pure in
// src/lib/billing/realized-margin-watch.test.ts. This suite exists for the half
// tsc cannot see: fragility rule 15 — a raw SQL fragment is only verified by
// EXECUTION. The aggregation splices margin-sql's fragments into a GROUP BY over
// jsonb meta keys with three different shapes across seven debit producers, and
// every one of those is a text expression the compiler never reads.
//
// So: seed ledger rows in the exact shapes the real producers write (N8), run
// the real query, and assert the grouping, the windows, the priced-debit subset,
// and that the pure core sees what the SQL produced.
//
//   npm run test:realized-margin        (needs DATABASE_URL / .env.local + DB up)
//
// Skips LOUDLY (exit 0) when Postgres isn't reachable, like the other DB suites.
// The aggregation is GLOBAL (no user filter), so every assertion is scoped to
// this run's own product/model names — a dev database's real debits are allowed
// to be in the result set and must not change any answer here.

import { randomUUID } from "node:crypto";
import pg from "pg";
import { ensureDatabaseUrl } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

ensureDatabaseUrl();

const RUN = randomUUID().slice(0, 8);
const USER = `rmargin-${RUN}`;
// Distinct per run so a leftover row from a crashed run can never make a later
// run pass (or fail) for the wrong reason.
const P_CHAT = "chat"; // the DEFAULT — proven via a unique model instead
const M_NOKIND = `rmargin-nokind-${RUN}`;
const P_TASK = `rmargin_task_${RUN}`;
const M_TASK = `rmargin-model-${RUN}`;
const P_IMAGE = `rmargin_image_${RUN}`;
const M_IMAGE = `rmargin-imgmodel-${RUN}`;
const P_CREATOR = `rmargin_creator_${RUN}`;
const P_UNPRICED = `rmargin_unpriced_${RUN}`;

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

async function main(): Promise<void> {
  console.log("\nRealized-margin sweep (DB)");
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

  const { loadRealizedMarginRows, findRealizedMarginRisks, runRealizedMarginSweep, resetRealizedMarginState } =
    await import("../src/lib/billing/realized-margin-watch.ts");
  const { getUnresolvedBelowFloor, resetUnresolvedBelowFloor } = await import(
    "../src/lib/billing/margin-watch.ts"
  );

  /** Insert one debit exactly as a producer would, at a chosen age. */
  const seed = async (opts: {
    amountMicro: number;
    meta: Record<string, unknown> | null;
    ageHours: number;
    kind?: string;
  }): Promise<void> => {
    await pool.query(
      `INSERT INTO wallet_ledger (id, user_id, kind, amount_micro, balance_after_micro, source, ref_id, meta, created_at)
       VALUES ($1, $2, $3, $4, 0, 'inference', $5, $6::jsonb, now() - make_interval(hours => $7))`,
      [
        randomUUID(),
        USER,
        opts.kind ?? "debit",
        -opts.amountMicro,
        `rmargin-${RUN}-${randomUUID().slice(0, 8)}`,
        opts.meta === null ? null : JSON.stringify(opts.meta),
        opts.ageHours,
      ]
    );
  };

  try {
    // ── Fixtures, in the exact meta shapes the producers write (N8) ──────────
    // chat: NO `kind` key, `model` = branded catalog id. 2 rows today, both
    // underwater (revenue $3 vs cost $6 → 0.5×).
    for (const _ of [0, 1]) {
      await seed({
        amountMicro: 1_500_000,
        meta: { model: M_NOKIND, realModel: "x", baseCostMicro: 3_000_000, baseCostEstimated: false },
        ageHours: 1,
      });
    }
    // llm_task: carries `kind` + `model`. $4 revenue / $2 cost = 2.0× (healthy),
    // one of the two rows priced off the substring table (estimated).
    await seed({
      amountMicro: 2_000_000,
      meta: { kind: P_TASK, model: M_TASK, baseCostMicro: 1_000_000, baseCostEstimated: false },
      ageHours: 1,
    });
    await seed({
      amountMicro: 2_000_000,
      meta: { kind: P_TASK, model: M_TASK, baseCostMicro: 1_000_000, baseCostEstimated: true },
      ageHours: 50, // >1d, <7d — proves the window split
    });
    // images: `modelId`, not `model` — the COALESCE's second leg.
    await seed({
      amountMicro: 2_000_000,
      meta: { kind: P_IMAGE, imageId: "x", modelId: M_IMAGE, baseCostMicro: 4_000_000, baseCostEstimated: false },
      ageHours: 2,
    });
    // creator: NO model key at all. Promo-funded in full.
    await seed({
      amountMicro: 1_400_000,
      meta: {
        kind: P_CREATOR,
        dealId: "d",
        baseCostMicro: 2_000_000,
        baseCostEstimated: false,
        promoFundedMicro: 1_400_000,
      },
      ageHours: 3,
    });
    // Unpriced: a producer that forgot baseCostMicro. Must vanish from BOTH legs.
    await seed({ amountMicro: 9_000_000, meta: { kind: P_UNPRICED, model: M_TASK }, ageHours: 1 });
    // A refund and a credit: neither is a debit, so neither may reach the sweep.
    await seed({ amountMicro: -500_000, kind: "refund", meta: { kind: P_TASK, model: M_TASK, baseCostMicro: 1 }, ageHours: 1 });
    // Old: outside the 7-day window entirely.
    await seed({
      amountMicro: 5_000_000,
      meta: { kind: P_TASK, model: M_TASK, baseCostMicro: 100_000_000, baseCostEstimated: false },
      ageHours: 24 * 9,
    });

    // ── The query actually runs (rule 15) ───────────────────────────────────
    console.log("\nAggregation SQL");
    const rows = await loadRealizedMarginRows();
    check("the aggregation executes against real Postgres", rows.length > 0, `${rows.length} rows`);

    const at = (window: "7d" | "1d", product: string, model: string | null) =>
      rows.find((r) => r.window === window && r.product === product && r.model === model);

    const chat7 = at("7d", P_CHAT, M_NOKIND);
    check(
      "a chat debit with NO meta.kind groups under 'chat' (N8 default)",
      chat7 !== undefined,
      JSON.stringify(rows.filter((r) => r.model === M_NOKIND))
    );
    check(
      "revenue and cost legs sum over the SAME rows",
      chat7?.revenueMicro === 3_000_000 && chat7?.costMicro === 6_000_000 && chat7?.debits === 2,
      JSON.stringify(chat7)
    );

    const img7 = at("7d", P_IMAGE, M_IMAGE);
    check("an image debit groups by meta.modelId (the COALESCE's 2nd leg)", img7 !== undefined, JSON.stringify(img7));

    const creator7 = at("7d", P_CREATOR, null);
    check("a creator debit groups by kind alone — it carries NO model key", creator7 !== undefined);
    check(
      "the promo-funded stamp is summed into its own leg (R1)",
      creator7?.promoFundedMicro === 1_400_000 && creator7?.revenueMicro === 1_400_000,
      JSON.stringify(creator7)
    );

    const task7 = at("7d", P_TASK, M_TASK);
    check(
      "an unpriced debit (no baseCostMicro) is excluded from BOTH legs",
      rows.every((r) => r.product !== P_UNPRICED),
      JSON.stringify(rows.filter((r) => r.product === P_UNPRICED))
    );
    check(
      "a refund row never reaches the debit-only subset",
      task7?.debits === 2 && task7?.revenueMicro === 4_000_000,
      JSON.stringify(task7)
    );
    check(
      "estimated-COGS rows are counted separately, not dropped",
      task7?.estimatedDebits === 1,
      JSON.stringify(task7)
    );
    check(
      "the ledger `source` column is NOT the discriminator — same source, 4 groups",
      new Set(rows.filter((r) => r.window === "7d" && r.product.startsWith("rmargin")).map((r) => r.product)).size === 3 &&
        chat7 !== undefined,
      JSON.stringify(rows.filter((r) => r.window === "7d").map((r) => r.product))
    );

    console.log("\nWindows (R3)");
    const task1 = at("1d", P_TASK, M_TASK);
    check(
      "the 1-day leg excludes a 50-hour-old row the 7-day leg counts",
      task1?.debits === 1 && task1?.revenueMicro === 2_000_000,
      JSON.stringify(task1)
    );
    check(
      "a 9-day-old row is outside both windows",
      (task7?.costMicro ?? 0) === 2_000_000,
      JSON.stringify(task7)
    );

    // ── SQL → pure core, end to end ─────────────────────────────────────────
    console.log("\nSQL → findRealizedMarginRisks");
    const risks = findRealizedMarginRisks(rows);
    const chatRisk = risks.find((r) => r.group === `${P_CHAT}|${M_NOKIND}`);
    check("the 0.5× chat group is reported as a loss", chatRisk?.severity === "loss", JSON.stringify(chatRisk));
    check(
      "the 2.0× task group is not reported at all",
      !risks.some((r) => r.group === `${P_TASK}|${M_TASK}`),
      JSON.stringify(risks.map((r) => r.group))
    );
    const creatorRisk = risks.find((r) => r.group === `${P_CREATOR}|-`);
    check(
      "a fully promo-funded loss still alerts on the BLENDED ratio (N3)",
      creatorRisk?.severity === "loss" && creatorRisk.driver.cashRatio === 0,
      JSON.stringify(creatorRisk)
    );

    console.log("\nSweep runner");
    resetRealizedMarginState();
    resetUnresolvedBelowFloor();
    const before = getUnresolvedBelowFloor();
    check("the heartbeat reads UNKNOWN before the sweep has reported", !before.ran, JSON.stringify(before));
    const realErr = console.error;
    console.error = () => {};
    let sweep;
    try {
      sweep = await runRealizedMarginSweep();
    } finally {
      console.error = realErr;
    }
    check("the sweep runs end to end without throwing", sweep.groups > 0, JSON.stringify({ groups: sweep.groups }));
    check(
      "it finds the seeded loss",
      sweep.risks.some((r) => r.group === `${P_CHAT}|${M_NOKIND}`),
      JSON.stringify(sweep.risks.map((r) => r.group))
    );
    // The remedy content is unit-tested per branch against fixture catalogs; what
    // this run proves is that EVERY alert carries one, whatever the environment
    // — including when the catalog can't be read at all (no CHAR_SECRETS_KEY
    // here). A catalog/pricing failure used to land in the sweep's outer catch
    // and return ZERO risks while groups were underwater; the remedy is a
    // convenience, the alert is the point.
    check(
      "every risk carries a remedy, even with no readable catalog",
      sweep.risks.every((r) => (r.remedy?.length ?? 0) > 0),
      JSON.stringify(sweep.risks.map((r) => r.remedy))
    );
    check(
      "an unmapped (flat-price) group's remedy is the re-measure runbook, not a price",
      sweep.risks.find((r) => r.group === `${P_CREATOR}|-`)?.remedy?.includes("re-measure") === true,
      JSON.stringify(sweep.risks.find((r) => r.group === `${P_CREATOR}|-`)?.remedy)
    );
    const after = getUnresolvedBelowFloor();
    check(
      "the sweep hands the heartbeat its unresolved below-floor count (R6)",
      after.ran && after.groups >= 2 && after.oldestDays === 0,
      JSON.stringify(after)
    );
    // A second run must not re-count the same group as newly-underwater, and a
    // recovered group must drop out — the age is what the heartbeat reports.
    const second = await runRealizedMarginSweep().then(() => getUnresolvedBelowFloor());
    check("a re-run keeps the same unresolved count (no double-counting)", second.groups === after.groups, JSON.stringify(second));
    resetRealizedMarginState();
    resetUnresolvedBelowFloor();
  } finally {
    // The ONE delete list (docs/operations/test-db-hygiene.md) — never a
    // hand-rolled DELETE, even for a suite that only writes ledger rows.
    const { failures } = await wipeTestFootprint(pool, { ids: [USER], keepUsers: true });
    if (failures.length > 0) console.error(`[cleanup] failed tables: ${failures.join(", ")}`);
    await pool.end().catch(() => {});
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}

void main();
