// The market-tracking cost basis — the DB half (fragility rule 15: the upsert
// and the catalog loader's cache token are only verified by execution):
//
//   npm run test:cost-auto            (needs DATABASE_URL / .env.local + DB up)
//
// Seeds a real catalog doc from a fixture, runs the refresh with an INJECTED
// roster (no network), and asserts end to end: a rise applies at once and the
// loaded catalog re-prices the estimate + the ceiling from it WITHOUT a manual
// reload (the cache token moves); a fall waits out the 7-day clock (backdated
// in SQL) and steps down ≤ 30 %; a roster with no eligible host changes nothing;
// `--reset` puts the YAML price back. CHAR_CATALOG_SOURCE=auto — the file path
// never sees the automation tables.
//
// Teardown: this suite's own tagged DELETE for catalog_cost_auto (no user key
// on that table) + the catalog doc restored from its snapshot.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();
const RUN = randomUUID().slice(0, 8);
const MODEL = `test-ca-${RUN}`;
const BACKEND = `test-vendor/ca-${RUN}`;
/** A second, cheap model (price 0.2/0.6) whose market sits BELOW its baseline:
 *  the pending-lower row it gets must not move its price by a rounding artifact. */
const MODEL_B = `test-ca-${RUN}-b`;
const BACKEND_B = `test-vendor/ca-${RUN}-b`;
const cfgPath = path.join(os.tmpdir(), `char-ca-test-${process.pid}.yaml`);
process.env.CHAR_MODELS_CONFIG = cfgPath;
process.env.CHAR_MODELS_RELOAD_TTL_MS = "0";
process.env.CHAR_CATALOG_SOURCE = "auto";
process.env.CHAR_ROUTING_POLICY = "1";
process.env.CHAR_SECRETS_KEY ??= "ca-tests-key";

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

const SEED_YAML = `
credentials:
  or-primary:
    provider: openrouter
    apiKey: sk-or-CA
defaultModelId: ${MODEL}
catalog:
  - id: ${MODEL}
    name: CA Test
    price: { inputPerMillion: 3, outputPerMillion: 9 }
    contextWindow: 100000
    backends:
      - { credential: or-primary, model: ${BACKEND}, priority: 1, cost: { inputPerMillion: 1, outputPerMillion: 3 } }
  - id: ${MODEL_B}
    name: CA Test B
    showToUsers: false
    price: { inputPerMillion: 0.2, outputPerMillion: 0.6 }
    contextWindow: 100000
    backends:
      - { credential: or-primary, model: ${BACKEND_B}, priority: 1 }
`;

/** Five hosts; `e` lacks `stop` so it is never eligible in the chat shape. */
const roster = (scale = 1) => ({
  ok: true as const,
  endpoints: (
    [
      ["a", 0.8, 2.4],
      ["b", 1.0, 3.0],
      ["c", 1.5, 4.5],
      ["d", 2.0, 6.0],
      ["e", 0.1, 0.3],
    ] as const
  ).map(([tag, p, c]) => ({
    tag,
    slug: tag,
    providerName: tag,
    quantization: null,
    contextLength: 200_000,
    maxCompletionTokens: 32_000,
    supportedParameters: tag === "e" ? ["temperature", "max_tokens"] : ["temperature", "top_p", "max_tokens", "stop"],
    price: { prompt: p * scale, completion: c * scale },
    listWorst: { prompt: p * scale, completion: c * scale },
    discount: 0,
    timeVarying: false,
    uptime30m: 100,
    uptime1d: 100,
    latencyP50Ms: 500,
    latencyP90Ms: 900,
    throughputP50: 40,
  })),
});

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("SELECT 1");
  } catch {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m Postgres not reachable (start the dev DB to run these)");
    await pool.end().catch(() => {});
    return;
  }
  writeFileSync(cfgPath, SEED_YAML, "utf-8");
  const cat = await import("../src/lib/billing/char-catalog.ts");
  const ca = await import("../src/lib/inference/cost-auto.ts");
  const { MARGIN_TARGET, PRICE_CEILING_FACTOR } = await import("../src/lib/billing/margin-policy.ts");

  const snapshot = (await pool.query<{ data: unknown; updated_at: string }>("SELECT data, updated_at FROM char_catalog WHERE id = 'global'")).rows[0] ?? null;
  await pool.query("DELETE FROM char_catalog WHERE id = 'global'");
  await cat.reimportCatalogFromFile();

  const realErr = console.error;
  const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
    console.error = () => {};
    try {
      return await fn();
    } finally {
      console.error = realErr;
    }
  };
  const model = async () => (await cat.loadCharConfig())?.catalog.find((m) => m.id === MODEL);
  const row = async () =>
    (await pool.query<{ cost_in: string; cost_out: string; observed_in: string; pending_lower_since: string | null; applied_at: string; updated_at: string }>(
      "SELECT cost_in, cost_out, observed_in, pending_lower_since, applied_at, updated_at FROM catalog_cost_auto WHERE model_id = $1",
      [MODEL]
    )).rows[0];

  try {
    console.log("\nBaseline (YAML price, no automation row)");
    const before = await model();
    check("the estimate is the YAML price", before?.price.inputPerMillion === 3 && before?.price.outputPerMillion === 9, JSON.stringify(before?.price));
    check("…and carries no declaredPrice / autoCost", before?.declaredPrice === undefined && before?.backends[0]?.autoCost === undefined);

    console.log("\nA market inside the band leaves the YAML price alone");
    // c = 1.0/3.0 on this roster: exactly the YAML price ÷ MARGIN_TARGET (3/9 → 1/3).
    const r0 = await quiet(() => ca.refreshAutoCosts({ endpoints: async (m) => (m === BACKEND_B ? roster(0.03) : roster(2 / 3)) }));
    check("hold: no change, and NO row written (nothing to record)", r0.ok && r0.changes.length === 0 && (await row()) === undefined, JSON.stringify(r0));
    const rowB = (await pool.query<{ cost_in: string; pending_lower_since: string | null }>("SELECT cost_in, pending_lower_since FROM catalog_cost_auto WHERE model_id = $1", [MODEL_B])).rows[0];
    check("the cheap model's LOWER market starts a clock (row with pending_lower_since, cost = its 6-dp baseline)", rowB?.pending_lower_since !== null && Number(rowB?.cost_in) === 0.066666, JSON.stringify(rowB));
    const b = (await cat.loadCharConfig())?.catalog.find((m) => m.id === MODEL_B);
    check("…and its price does NOT move (0.2/0.6 re-priced from 0.066666/0.2 is still 0.2/0.6)", b?.price.inputPerMillion === 0.2 && b?.price.outputPerMillion === 0.6, JSON.stringify(b?.price));

    console.log("\nA rise applies immediately and the loaded catalog follows");
    const r1 = await quiet(() => ca.refreshAutoCosts({ endpoints: async (m) => (m === BACKEND_B ? roster(0.03) : roster()) }));
    check("refresh ok, two backends, one change (model B stays on its lower clock)", r1.ok && r1.backends === 2 && r1.changes.length === 1, JSON.stringify(r1));
    check("the change is a RAISE from the YAML baseline (price ÷ 3 = 1/3) to the 3rd-cheapest eligible host (c = 1.5/4.5)",
      r1.changes[0]?.action === "raise" && r1.changes[0]?.to.inputPerMillion === 1.5 && r1.changes[0]?.to.outputPerMillion === 4.5,
      JSON.stringify(r1.changes));
    const row1 = await row();
    check("the row holds the applied cost and the observation", Number(row1?.cost_in) === 1.5 && Number(row1?.observed_in) === 1.5 && row1?.pending_lower_since === null, JSON.stringify(row1));
    const after = await model(); // loadCharConfig, NOT reload: the cache token must move on its own
    check("the estimate is now priced from the auto cost (3× rounded up to a dime)",
      after?.price.inputPerMillion === 4.5 && after?.price.outputPerMillion === 13.5, JSON.stringify(after?.price));
    check("…the YAML price is kept as declaredPrice", after?.declaredPrice?.inputPerMillion === 3 && after?.declaredPrice?.outputPerMillion === 9, JSON.stringify(after?.declaredPrice));
    check("…the backend exposes the applied auto cost", after?.backends[0]?.autoCost?.cost.inputPerMillion === 1.5, JSON.stringify(after?.backends[0]?.autoCost));
    const mp = after?.backends[0]?.routing?.maxPrice;
    check("…and the ceiling follows the new estimate (estimate / MARGIN_TARGET × PRICE_CEILING_FACTOR)",
      Math.abs((mp?.prompt ?? 0) - (4.5 / MARGIN_TARGET) * PRICE_CEILING_FACTOR) < 1e-9 && Math.abs((mp?.completion ?? 0) - (13.5 / MARGIN_TARGET) * PRICE_CEILING_FACTOR) < 1e-9,
      JSON.stringify(mp));
    check("≥ 3 roster hosts sit under that ceiling", roster().endpoints.filter((h) => h.listWorst.prompt <= (mp?.prompt ?? 0) && h.listWorst.completion <= (mp?.completion ?? 0)).length >= 3);

    console.log("\nA steady market holds");
    const r2 = await quiet(() => ca.refreshAutoCosts({ endpoints: async (m) => (m === BACKEND_B ? roster(0.03) : roster()) }));
    const row2 = await row();
    check("no change on the same roster", r2.changes.length === 0 && Number(row2?.cost_in) === 1.5, JSON.stringify(r2));
    check("applied_at is untouched by a hold", String(row2?.applied_at) === String(row1?.applied_at));

    console.log("\nA fall waits out the clock, then steps down ≤ 30 %");
    const cheap = roster(1 / 3); // c = 0.5/1.5, −67 %
    const r3 = await quiet(() => ca.refreshAutoCosts({ endpoints: async (m) => (m === BACKEND_B ? roster(0.03) : cheap) }));
    const row3 = await row();
    check("first lower observation → pending, cost unchanged", r3.changes.length === 0 && row3?.pending_lower_since !== null && Number(row3?.cost_in) === 1.5, JSON.stringify(row3));
    check("…the estimate is still 4.5/13.5", (await model())?.price.inputPerMillion === 4.5);
    await pool.query("UPDATE catalog_cost_auto SET pending_lower_since = now() - interval '8 days' WHERE model_id = $1", [MODEL]);
    const r4 = await quiet(() => ca.refreshAutoCosts({ endpoints: async (m) => (m === BACKEND_B ? roster(0.03) : cheap) }));
    const row4 = await row();
    check("after 7 days the cost lowers by the capped step (1.5 → 1.05)", r4.changes[0]?.action === "lower" && Math.abs(Number(row4?.cost_in) - 1.05) < 1e-6, JSON.stringify({ r4, row4 }));
    check("…the clock keeps running for the next step", row4?.pending_lower_since !== null);
    const lowered = await model();
    check("…and the estimate steps down with it (1.05 × 3 → $3.20 rounded up to a dime)", lowered?.price.inputPerMillion === 3.2, JSON.stringify(lowered?.price));

    console.log("\nA rise resets a running lower clock");
    const r5 = await quiet(() => ca.refreshAutoCosts({ endpoints: async (m) => (m === BACKEND_B ? roster(0.03) : roster(2)) }));
    const row5 = await row();
    check("raise applied, pending cleared", r5.changes[0]?.action === "raise" && Number(row5?.cost_in) === 3 && row5?.pending_lower_since === null, JSON.stringify(row5));

    console.log("\nGuardrails");
    const none = { ok: true as const, endpoints: roster().endpoints.map((h) => ({ ...h, supportedParameters: ["temperature"] })) };
    const r6 = await quiet(() => ca.refreshAutoCosts({ endpoints: async () => none }));
    check("no eligible host → skipped, nothing written", r6.skipped.some((s) => s.reason === "no_eligible") && Number((await row())?.cost_in) === 3, JSON.stringify(r6));
    const r7 = await quiet(() => ca.refreshAutoCosts({ endpoints: async () => ({ ok: false as const, error: "boom" }) }));
    check("unreadable roster → skipped, nothing written", r7.skipped.some((s) => s.reason === "roster_unreadable") && Number((await row())?.cost_in) === 3, JSON.stringify(r7));
    const r8 = await quiet(() => ca.refreshAutoCosts({ endpoints: async () => roster(), only: "some-other-model" }));
    check("`only` another model touches nothing here", r8.backends === 0 && Number((await row())?.cost_in) === 3);

    console.log("\nReset → the YAML price again");
    const n = await ca.resetAutoCost(MODEL);
    const reset = await model(); // loadCharConfig: a DELETE must move the cache token too (model B's row is still there)
    check("one row dropped (model B's row untouched)", n === 1 && (await pool.query("SELECT 1 FROM catalog_cost_auto WHERE model_id = $1", [MODEL_B])).rowCount === 1);
    check("the estimate is the YAML price again, no declaredPrice", reset?.price.inputPerMillion === 3 && reset?.declaredPrice === undefined, JSON.stringify(reset?.price));
  } finally {
    await pool.query("DELETE FROM catalog_cost_auto WHERE model_id LIKE 'test-ca-%'").catch(() => {});
    await pool.query("DELETE FROM char_catalog WHERE id = 'global'").catch(() => {});
    if (snapshot)
      await pool
        .query("INSERT INTO char_catalog (id, data, updated_at) VALUES ('global', $1::jsonb, $2)", [JSON.stringify(snapshot.data), snapshot.updated_at])
        .catch((e) => console.warn("could not restore the pre-test catalog doc:", e));
    await pool.end().catch(() => {});
    const { pgPool } = await import("../src/lib/auth/db.ts");
    await pgPool.end().catch(() => {});
  }
  console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("cost-auto test harness error:", e);
  process.exit(2);
});
