// Realized-margin sweep — the DB half.
//
// The threshold logic is unit-tested pure in
// src/lib/billing/realized-margin-watch.test.ts. This suite exists for the half
// tsc cannot see: fragility rule 15 — a raw SQL fragment is only verified by
// EXECUTION. The aggregation splices margin-sql's fragments into a GROUP BY over
// jsonb meta keys with three different shapes across seven debit producers, and
// every one of those is a text expression the compiler never reads.
//
// So: seed ledger rows in the exact shapes the real producers write, run the
// real query, and assert the grouping, the window, the priced-debit subset, and
// that the sweep alerts on what the SQL produced.
//
//   npm run test:billing:margin        (needs DATABASE_URL / .env.local + DB up)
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
// Cost-plus (2026-09-06): two groups priced off real provider costs — one ON the
// target (quiet) and one at 4× (drift). The chargeBasis key is what the SQL's
// cost_plus_debits column counts; only executing it proves the fragment.
const P_CP = `rmargin_cp_${RUN}`;
const M_CP_OK = `rmargin-cp-ok-${RUN}`;
const M_CP_DRIFT = `rmargin-cp-drift-${RUN}`;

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

  const { loadRealizedMarginRows, findRealizedMarginRisks, runRealizedMarginSweep } = await import(
    "../src/lib/billing/realized-margin-watch.ts"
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
    // ── Fixtures, in the exact meta shapes the producers write ──────────────
    // chat: NO `kind` key, `model` = branded catalog id. 2 rows today, both
    // underwater (revenue $3 vs cost $6 → 0.5×).
    for (const _ of [0, 1]) {
      await seed({
        amountMicro: 1_500_000,
        meta: { model: M_NOKIND, realModel: "x", baseCostMicro: 3_000_000, baseCostEstimated: false },
        ageHours: 1,
      });
    }
    // llm_task: carries `kind` + `model`. $4 revenue / $2 cost = 2.0× (healthy);
    // one row is 50h old — still inside the 7-day window.
    await seed({
      amountMicro: 2_000_000,
      meta: { kind: P_TASK, model: M_TASK, baseCostMicro: 1_000_000, baseCostEstimated: false },
      ageHours: 1,
    });
    await seed({
      amountMicro: 2_000_000,
      meta: { kind: P_TASK, model: M_TASK, baseCostMicro: 1_000_000, baseCostEstimated: true },
      ageHours: 50,
    });
    // images: `modelId`, not `model` — the COALESCE's second leg.
    await seed({
      amountMicro: 2_000_000,
      meta: { kind: P_IMAGE, imageId: "x", modelId: M_IMAGE, baseCostMicro: 4_000_000, baseCostEstimated: false },
      ageHours: 2,
    });
    // creator: NO model key at all. (Older rows may still carry the retired
    // promoFundedMicro stamp — it must be ignored harmlessly.)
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
    // Cost-plus: 10 rows each. ok → revenue 3.0× cost; drift → 4.0× cost.
    for (const _ of Array.from({ length: 10 })) {
      await seed({ amountMicro: 300_000, meta: { kind: P_CP, model: M_CP_OK, baseCostMicro: 100_000, baseCostEstimated: false, chargeBasis: "provider_cost" }, ageHours: 1 });
      await seed({ amountMicro: 400_000, meta: { kind: P_CP, model: M_CP_DRIFT, baseCostMicro: 100_000, baseCostEstimated: false, chargeBasis: "provider_cost" }, ageHours: 1 });
    }
    // Unpriced: a producer that forgot baseCostMicro. Must vanish from BOTH legs.
    await seed({ amountMicro: 9_000_000, meta: { kind: P_UNPRICED, model: M_TASK }, ageHours: 1 });
    // A refund: not a debit, so it may never reach the sweep.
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

    const at = (product: string, model: string | null) =>
      rows.find((r) => r.product === product && r.model === model);

    const chat = at(P_CHAT, M_NOKIND);
    check(
      "a chat debit with NO meta.kind groups under 'chat' (the COALESCE default)",
      chat !== undefined,
      JSON.stringify(rows.filter((r) => r.model === M_NOKIND))
    );
    check(
      "revenue and cost legs sum over the SAME rows",
      chat?.revenueMicro === 3_000_000 && chat?.costMicro === 6_000_000 && chat?.debits === 2,
      JSON.stringify(chat)
    );

    const img = at(P_IMAGE, M_IMAGE);
    check("an image debit groups by meta.modelId (the COALESCE's 2nd leg)", img !== undefined, JSON.stringify(img));

    const creator = at(P_CREATOR, null);
    check("a creator debit groups by kind alone — it carries NO model key", creator !== undefined);

    const task = at(P_TASK, M_TASK);
    check(
      "an unpriced debit (no baseCostMicro) is excluded from BOTH legs",
      rows.every((r) => r.product !== P_UNPRICED),
      JSON.stringify(rows.filter((r) => r.product === P_UNPRICED))
    );
    check(
      "a refund row never reaches the debit-only subset",
      task?.debits === 2 && task?.revenueMicro === 4_000_000,
      JSON.stringify(task)
    );
    check(
      "a 9-day-old row is outside the 7-day window; a 50-hour one is inside",
      task?.costMicro === 2_000_000,
      JSON.stringify(task)
    );
    check(
      "the ledger `source` column is NOT the discriminator — same source, distinct groups",
      // task, image, creator + the cost-plus product seeded 2026-09-06
      new Set(rows.filter((r) => r.product.startsWith("rmargin")).map((r) => r.product)).size === 4 &&
        chat !== undefined,
      JSON.stringify(rows.map((r) => r.product))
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
    check(
      "the model-less creator loss is reported under kind|-",
      risks.find((r) => r.group === `${P_CREATOR}|-`)?.severity === "loss",
      JSON.stringify(risks.map((r) => r.group))
    );
    const cpOk = rows.find((r) => r.product === P_CP && r.model === M_CP_OK);
    check("cost_plus_debits counts the chargeBasis rows (the SQL fragment executes)", cpOk?.costPlusDebits === 10 && cpOk.debits === 10, JSON.stringify(cpOk));
    check("a cost-plus group ON the target is quiet", !risks.some((r) => r.group === `${P_CP}|${M_CP_OK}`), JSON.stringify(risks.map((r) => r.group)));
    check(
      "a cost-plus group at 4.0× is reported as drift",
      risks.find((r) => r.group === `${P_CP}|${M_CP_DRIFT}`)?.severity === "drift",
      JSON.stringify(risks.find((r) => r.group === `${P_CP}|${M_CP_DRIFT}`))
    );
    check("the 2.0× FIXED task group is still not judged by the drift band", !risks.some((r) => r.group === `${P_TASK}|${M_TASK}`));

    console.log("\nSweep runner");
    // alertPaymentAnomaly ALWAYS console.errors (the unthrottled lossless leg),
    // so capturing log lines observes the alerts without stubbing the module.
    const realErr = console.error;
    const errLines: string[] = [];
    console.error = (...a: unknown[]) => {
      errLines.push(a.map((x) => String(x)).join(" "));
    };
    let sweep;
    try {
      sweep = await runRealizedMarginSweep();
    } finally {
      console.error = realErr;
    }
    check("the sweep runs end to end without throwing", sweep.ok && sweep.groups > 0, JSON.stringify({ ok: sweep.ok, groups: sweep.groups }));
    check(
      "it finds the seeded loss",
      sweep.risks.some((r) => r.group === `${P_CHAT}|${M_NOKIND}`),
      JSON.stringify(sweep.risks.map((r) => r.group))
    );
    check(
      "the loss alerts as realized-margin-loss with the group and the remedy",
      errLines.some(
        (l) => l.includes("realized-margin-loss") && l.includes(M_NOKIND) && l.includes("catalog:reprice")
      ),
      errLines.filter((l) => l.includes("payment-anomaly")).join("\n").slice(0, 500)
    );

    // The platform-COGS sweep rides the same daily tick; its raw 24h SQL is
    // likewise only verified by execution (rule 15). Null = the query failed.
    const { runPlatformCogsSweep } = await import("../src/lib/billing/platform-cogs-watch.ts");
    const cogs = await runPlatformCogsSweep();
    check(
      "the platform-COGS 24h SQL executes against real Postgres",
      cogs.cogs24hMicro != null,
      JSON.stringify(cogs)
    );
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
