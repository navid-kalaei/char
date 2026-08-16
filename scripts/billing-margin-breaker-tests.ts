// The R2 margin breaker, end to end against real Postgres
// (margin-integrity-plan.md §4b R2, decided AUTO-TRIP in §6.7).
//
// The guardrail LOGIC is unit-tested pure in
// src/lib/billing/realized-margin-watch.test.ts. This suite exists for the two
// halves no unit test can reach:
//
//  1. **The trip is a real catalog write.** It must go through mutateCatalog →
//     mutateDoc (advisory-locked) → validateConfig, land in the char_catalog
//     doc, and SURVIVE a reload — a marker that vanishes on restart is not a
//     durable record, and a raw write that skipped validateConfig would poison
//     every subsequent catalog load.
//  2. **The disable actually takes the model off the menu.** After the trip,
//     `resolveCatalogModel` must return null (which is what makes a managed turn
//     503 `managed_model_unavailable` at prepare-chat-turn.ts:~217) and the model
//     must be gone from the public catalog the picker renders.
//
// Also executes P8's two-legged aggregation once (fragility rule 15: tsc cannot
// validate a raw SQL fragment; only running it can — and P8's UNION over
// usage_event + wallet_ledger is entirely text the compiler never reads).
//
//   npm run test:billing:breaker    (needs DATABASE_URL / .env.local + DB up)
//
// Skips LOUDLY (exit 0) when Postgres isn't reachable, like the other DB suites.
//
// NOTE — this suite REPLACES the char_catalog doc with a fixture and restores
// the original in `finally`, so it is safe to run against a seeded dev DB.

import { randomUUID } from "node:crypto";
import { writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { ensureDatabaseUrl } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

ensureDatabaseUrl();

// A key so the credentials block encrypts/decrypts on seed + read.
process.env.CHAR_SECRETS_KEY ??= "margin-breaker-tests-key";
// The DB doc is the source of truth here — the breaker WRITES it.
delete process.env.CHAR_CATALOG_SOURCE;

const RUN = randomUUID().slice(0, 8);
const USER = `mbreaker-${RUN}`;
const M_SINK = "brk-sink"; // eligible: user-facing, not a pin
const M_DEFAULT = "brk-default"; // the default model — must never auto-trip
const M_INTERNAL = "brk-internal"; // showToUsers:false — must never auto-trip

const cfgPath = path.join(os.tmpdir(), `char-models-breaker-${process.pid}.yaml`);
process.env.CHAR_MODELS_CONFIG = cfgPath;

// Prices are irrelevant to the breaker (it reads the LEDGER, not the catalog),
// but must clear assertPriceCoversDeclaredCosts — no declared backend costs here.
const SEED_YAML = `
credentials:
  or-primary:
    provider: openrouter
    apiKey: sk-or-BREAKER
defaultModelId: ${M_DEFAULT}
catalog:
  - id: ${M_DEFAULT}
    name: Breaker Default
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: or-primary, model: openai/gpt-4o-mini, priority: 1 }
  - id: ${M_SINK}
    name: Breaker Sink
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: or-primary, model: openai/gpt-4o, priority: 1 }
  - id: ${M_INTERNAL}
    name: Breaker Internal
    showToUsers: false
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: or-primary, model: openai/gpt-4o, priority: 1 }
`;

// A model whose branded price sits BELOW its own declared backend cost. It
// LOADS fine (validateConfig doesn't judge margin) but makes every mutateCatalog
// write throw on assertPriceCoversDeclaredCosts — the deterministic stand-in for
// "the catalog refused the breaker's write".
const UNWRITEABLE_MODEL = `catalog:
  - id: brk-underpriced
    name: Breaker Underpriced
    showToUsers: false
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - credential: or-primary
        model: openai/gpt-4o
        priority: 1
        cost: { inputPerMillion: 50, outputPerMillion: 60 }`;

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
  console.log("\nMargin breaker (R2, DB)");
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

  // Preserve whatever catalog this database already has.
  const { rows: saved } = await pool.query<{ data: unknown; updated_at: string }>(
    "SELECT data, updated_at FROM char_catalog WHERE id = 'global'"
  );
  const original = saved[0] ?? null;

  writeFileSync(cfgPath, SEED_YAML, "utf-8");
  const cat = await import("../src/lib/billing/char-catalog.ts");
  const { runRealizedMarginSweep, resetRealizedMarginState } = await import(
    "../src/lib/billing/realized-margin-watch.ts"
  );
  const { runPlatformCogsSweep, cogsSpike } = await import("../src/lib/billing/platform-cogs-watch.ts");
  const { resetUnresolvedBelowFloor } = await import("../src/lib/billing/margin-watch.ts");

  /** One priced debit, exactly as chat's settle meta writes it (N8: no `kind`). */
  const seedDebit = async (model: string, revenueMicro: number, costMicro: number): Promise<void> => {
    await pool.query(
      `INSERT INTO wallet_ledger (id, user_id, kind, amount_micro, balance_after_micro, source, ref_id, meta, created_at)
       VALUES ($1, $2, 'debit', $3, 0, 'inference', $4, $5::jsonb, now() - make_interval(hours => 6))`,
      [
        randomUUID(),
        USER,
        -revenueMicro,
        `mbreaker-${RUN}-${randomUUID().slice(0, 8)}`,
        JSON.stringify({ model, realModel: "x", baseCostMicro: costMicro, baseCostEstimated: false }),
      ]
    );
  };

  try {
    // Start from a clean doc, then seed OUR fixture catalog into Postgres.
    await pool.query("DELETE FROM char_catalog WHERE id = 'global'");
    await cat.reimportCatalogFromFile();

    // ── Fixtures: three groups, all deeply underwater and well over both floors.
    // $30 revenue against $120 COGS over the 7d window = 0.25×, $12.86/day of
    // bleed — past MARGIN_FLOOR and past BREAKER_LOSS_FLOOR_MICRO_PER_DAY.
    for (const model of [M_SINK, M_DEFAULT, M_INTERNAL]) {
      await seedDebit(model, 30_000_000, 120_000_000);
    }

    console.log("\nBefore the sweep");
    check("the eligible model is public", (await cat.getPublicCatalog()).some((m) => m.id === M_SINK));
    check("it resolves for a managed turn", (await cat.resolveCatalogModel(M_SINK)) !== null);

    // ── The sweep ───────────────────────────────────────────────────────────
    resetRealizedMarginState();
    resetUnresolvedBelowFloor();
    const realErr = console.error;
    /** Run the sweep with console.error captured — that channel is also where
     *  alertPaymentAnomaly writes its lossless record, so it is how this suite
     *  reads the alerts without stubbing the module. */
    const sweepCapturing = async (): Promise<{ result: Awaited<ReturnType<typeof runRealizedMarginSweep>>; log: string }> => {
      const lines: string[] = [];
      console.error = (...args: unknown[]) => void lines.push(args.map((a) => String(a)).join(" "));
      try {
        return { result: await runRealizedMarginSweep(), log: lines.join("\n") };
      } finally {
        console.error = realErr;
      }
    };
    const { result: sweep, log: sweepLog } = await sweepCapturing();

    console.log("\nThe trip");
    check(
      "the breaker disabled the eligible model",
      sweep.tripped.includes(M_SINK),
      JSON.stringify(sweep.tripped)
    );
    check(
      "it did NOT trip the default model (validateConfig would reject it)",
      !sweep.tripped.includes(M_DEFAULT),
      JSON.stringify(sweep.tripped)
    );
    check(
      "it did NOT trip the internal model (repin, don't take the surface down)",
      !sweep.tripped.includes(M_INTERNAL),
      JSON.stringify(sweep.tripped)
    );
    check(
      "every underwater group still ALERTED — a held trip is never silence",
      [M_SINK, M_DEFAULT, M_INTERNAL].every((m) => sweep.risks.some((r) => r.model === m)),
      JSON.stringify(sweep.risks.map((r) => r.group))
    );
    check(
      "the trip gets its OWN loud alert scope, so no margin flood can throttle it away",
      sweepLog.includes("margin-breaker-tripped") && sweepLog.includes("AUTO-DISABLED"),
      sweepLog.slice(0, 400)
    );
    check(
      "…naming the model and the manual re-enable path",
      sweepLog.includes(M_SINK) && sweepLog.includes("/admin/char-models")
    );
    check(
      "a held group's alert says WHY the breaker stood down",
      sweepLog.includes("is-the-default-model") && sweepLog.includes("internal-model-repin-at-/admin/prompts"),
      sweepLog.slice(0, 400)
    );

    console.log("\nThe model is off the menu (the 503 path)");
    // This is exactly what makes a managed turn 503 at prepare-chat-turn.ts:~217:
    // `resolveCatalogModel` returning null while the catalog itself is still
    // enabled selects `managed_model_unavailable` over `managed_unconfigured`.
    await cat.reloadCharConfig();
    check("resolveCatalogModel now returns null → a managed turn 503s", (await cat.resolveCatalogModel(M_SINK)) === null);
    check(
      "…as managed_model_unavailable, not managed_unconfigured (the catalog is still up)",
      await cat.isCharCatalogEnabled()
    );
    check("it is gone from the public catalog the picker renders", !(await cat.getPublicCatalog()).some((m) => m.id === M_SINK));
    check("the other models keep serving — the blast radius is ONE model", (await cat.resolveCatalogModel(M_DEFAULT)) !== null);

    console.log("\nThe durable record");
    // A FRESH read of the doc (not the process cache): the record has to survive
    // a restart, which is the whole point of not keeping it in memory.
    const { rows: docRows } = await pool.query<{ data: { catalog: { id: string; enabled?: boolean; breakerTrip?: { at: string; ratio: number; why: string } }[] } }>(
      "SELECT data FROM char_catalog WHERE id = 'global'"
    );
    const persisted = docRows[0]?.data.catalog.find((m) => m.id === M_SINK);
    check("the disable is persisted in the catalog doc", persisted?.enabled === false, JSON.stringify(persisted));
    check(
      "…beside a breaker-trip record with when/why/ratio",
      typeof persisted?.breakerTrip?.at === "string" &&
        persisted.breakerTrip.ratio === 0.25 &&
        persisted.breakerTrip.why.includes("0.25×"),
      JSON.stringify(persisted?.breakerTrip)
    );
    const adminView = await cat.getAdminCatalogView();
    check(
      "an admin can see it was the BREAKER, not a person",
      adminView.catalog.find((m) => m.id === M_SINK)?.breakerTrip?.why.includes("losing") === true,
      JSON.stringify(adminView.catalog.find((m) => m.id === M_SINK)?.breakerTrip)
    );
    check(
      "a model an ADMIN disabled carries no such record",
      adminView.catalog.find((m) => m.id === M_INTERNAL)?.breakerTrip === undefined
    );

    console.log("\nA second sweep does not double-trip");
    // The 7-day window keeps reporting this loss for a week after the model
    // stopped serving, so the second sweep sees the SAME evidence. It must not
    // rewrite the record (which would reset the trip's age) or re-alert.
    const { result: second } = await sweepCapturing();
    check("the second run trips nothing", second.tripped.length === 0, JSON.stringify(second.tripped));
    const trippedAt = persisted?.breakerTrip?.at;
    const stillTripped = (await cat.getAdminCatalogView()).catalog.find((m) => m.id === M_SINK);
    check(
      "…and the original trip record is untouched (same timestamp, not re-stamped)",
      trippedAt !== undefined && stillTripped?.breakerTrip?.at === trippedAt,
      JSON.stringify({ trippedAt, now: stillTripped?.breakerTrip?.at })
    );

    console.log("\nRe-enable is the reset");
    await cat.adminSetModelEnabled(M_SINK, true);
    const reenabled = (await cat.getAdminCatalogView()).catalog.find((m) => m.id === M_SINK);
    check("re-enabling in the admin editor clears the trip record", reenabled?.breakerTrip === undefined, JSON.stringify(reenabled?.breakerTrip));
    check("…and puts the model back on the menu", (await cat.resolveCatalogModel(M_SINK)) !== null);

    console.log("\nThe seed can't silently un-trip it (catalog:seed --force)");
    // Re-trip, then force-import the YAML (which has no idea the model was
    // disabled) — the sweep the seed script runs afterwards must take it down again.
    await sweepCapturing();
    await cat.reimportCatalogFromFile();
    check("the force-seed DOES re-enable the model (the hazard)", (await cat.resolveCatalogModel(M_SINK)) !== null);
    const { result: afterSeed } = await sweepCapturing();
    check(
      "…and the sweep the seed script runs re-trips it immediately",
      afterSeed.tripped.includes(M_SINK),
      JSON.stringify(afterSeed.tripped)
    );

    console.log("\nA refused catalog write degrades to alert-only, loudly");
    // The guardrails keep the breaker away from the pins that validateConfig
    // rejects, but mutateCatalog can refuse a write for reasons the sweep can't
    // see — here a DIFFERENT model already violating the price-vs-declared-cost
    // guard, which makes EVERY catalog write throw. The breaker must not swallow
    // that, must not write around mutateCatalog, and must leave the model serving.
    writeFileSync(cfgPath, SEED_YAML.replace("catalog:", UNWRITEABLE_MODEL), "utf-8");
    await cat.reimportCatalogFromFile(); // validateConfig passes; the price guard is a WRITE-path check
    check("the model is serving again before the refused trip", (await cat.resolveCatalogModel(M_SINK)) !== null);
    const { result: refused, log: refusedLog } = await sweepCapturing();
    check("nothing tripped — the write was refused", refused.tripped.length === 0, JSON.stringify(refused.tripped));
    check("the model is STILL enabled (no partial/raw write)", (await cat.resolveCatalogModel(M_SINK)) !== null);
    check(
      "…and it alerted 'wanted to trip, could not' with the manual fallback",
      refusedLog.includes("margin-breaker-failed") && refusedLog.includes("AUTOMATIC DISABLE FAILED"),
      refusedLog.slice(0, 400)
    );
    check(
      "the catalog still LOADS — a refused write never poisons it",
      (await cat.getAdminCatalogView()).ok
    );

    // ── P8: the aggregation EXECUTES (rule 15) ──────────────────────────────
    console.log("\nPlatform-COGS aggregation (P8)");
    const cogs = await runPlatformCogsSweep();
    check("the two-legged UNION executes against real Postgres", Array.isArray(cogs.buckets));
    const today = cogs.buckets.find((b) => b.bucket === 0);
    check(
      "the ledger leg counts this run's seeded COGS in the last-24h bucket",
      (today?.micro ?? 0) >= 360_000_000,
      JSON.stringify(today)
    );
    check(
      "buckets are trailing 24h windows, never negative",
      cogs.buckets.every((b) => b.bucket >= 0),
      JSON.stringify(cogs.buckets.map((b) => b.bucket))
    );
    check(
      "the pure threshold agrees with the sweep's verdict on the same buckets",
      (cogsSpike(cogs.buckets, 3) === null) === (cogs.spike === null)
    );
  } finally {
    // The ONE delete list (docs/operations/test-db-hygiene.md) — never a
    // hand-rolled DELETE, even for a suite that only writes ledger rows.
    const { failures } = await wipeTestFootprint(pool, { ids: [USER], keepUsers: true });
    if (failures.length > 0) console.error(`[cleanup] failed tables: ${failures.join(", ")}`);
    // Put the machine's real catalog back exactly as we found it.
    await pool.query("DELETE FROM char_catalog WHERE id = 'global'");
    if (original) {
      await pool.query("INSERT INTO char_catalog (id, data, updated_at) VALUES ('global', $1::jsonb, $2)", [
        JSON.stringify(original.data),
        original.updated_at,
      ]);
    }
    rmSync(cfgPath, { force: true });
    await pool.end().catch(() => {});
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}

void main();
