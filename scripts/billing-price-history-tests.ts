// Backend cost history — the DB half (margin-integrity-plan.md §4 P6).
//
// This suite exists for fragility rule 15: `recordPriceHistory` writes a drizzle
// INSERT carrying a raw `sql\`current_date\`` value plus a raw DELETE for the
// yearly prune, and neither is anything tsc can verify. Only EXECUTION proves
// the current_date value lands as a date, that the (day, model) primary key
// makes a same-day re-run a no-op, and that the prune's date arithmetic is
// right.
//
//   npm run test:billing:history      (needs DATABASE_URL / .env.local + DB up)
//
// Skips LOUDLY (exit 0) when Postgres isn't reachable, like the other DB suites.
// provider_price_history is NOT user-keyed, so scripts/lib/test-cleanup.mjs (the
// ONE delete list, which is keyed by user) has nothing to own here and is
// deliberately untouched — this suite scopes every row to its own run-unique
// model ids and drops exactly those at the end.

import { randomUUID } from "node:crypto";
import pg from "pg";
import { ensureDatabaseUrl } from "./test-support.ts";
// TYPE-only at the top level; the module itself is imported DYNAMICALLY inside
// main(), after ensureDatabaseUrl(). A static import is hoisted above it, and
// `@/db/index` builds its pool at module load — so importing margin-watch up
// here hands the pool an empty connection string (ECONNREFUSED). Same shape as
// billing-realized-margin-tests.ts.
import type { BackendPricing } from "@/lib/billing/margin-watch";
import type { CharConfig, CharModel } from "@/lib/billing/char-catalog";

ensureDatabaseUrl();

const RUN = randomUUID().slice(0, 8);
const M_A = `phist-a-${RUN}`;
const M_B = `phist-b-${RUN}`;
const M_UNPRICED = `phist-unpriced-${RUN}`;
const M_OFF_CATALOG = `phist-offcatalog-${RUN}`;
const MINE = `phist-%-${RUN}`;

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

function model(id: string, backends: string[]): CharModel {
  return {
    id,
    name: id,
    description: "",
    enabled: true,
    showToUsers: false,
    price: { inputPerMillion: 1, outputPerMillion: 1 },
    backends: backends.map((m, i) => ({ credential: "or", model: m, priority: i + 1 })),
  };
}

const cfg: CharConfig = {
  credentials: { or: { name: "or", provider: "openrouter", apiKey: "x" } },
  // Two models sharing a backend proves the dedupe: one row per model per day,
  // not one per (catalog entry, backend) pair.
  catalog: [model("branded-1", [M_A, M_B]), model("branded-2", [M_A, M_UNPRICED])],
};

const pricing = new Map<string, BackendPricing>([
  [M_A, { inputPerMillion: 0.75, outputPerMillion: 2.4 }],
  [M_B, { inputPerMillion: 1.4, outputPerMillion: 4.4 }],
  // In the /models payload but NOT in our catalog — must never be persisted:
  // the whole point is ~10 rows a day, not the ~400 OpenRouter lists.
  [M_OFF_CATALOG, { inputPerMillion: 9, outputPerMillion: 9 }],
]);

async function main(): Promise<void> {
  console.log("\nBackend cost history (DB)");
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    process.exit(0);
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("SELECT 1");
  } catch {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m Postgres unreachable");
    await pool.end().catch(() => {});
    process.exit(0);
  }

  const { catalogBackendModels, recordPriceHistory, PRICE_HISTORY_RETENTION_DAYS } = await import(
    "../src/lib/billing/margin-watch.ts"
  );

  try {
    check(
      "catalogBackendModels dedupes a backend two branded models share",
      catalogBackendModels(cfg).sort().join(",") === [M_A, M_B, M_UNPRICED].sort().join(",")
    );

    const wrote = await recordPriceHistory(cfg, pricing);
    check("records one row per priced CATALOG backend", wrote === 2, String(wrote));

    const { rows } = await pool.query<{
      model_id: string;
      observed_at: string;
      input_per_m_micro: string;
      output_per_m_micro: string;
    }>(`SELECT * FROM provider_price_history WHERE model_id LIKE $1 ORDER BY model_id`, [MINE]);
    check("wrote exactly the two priced backends", rows.length === 2, JSON.stringify(rows.map((r) => r.model_id)));
    check(
      "a catalog backend with no live pricing is skipped, not written as 0",
      !rows.some((r) => r.model_id === M_UNPRICED)
    );
    check(
      "a priced model OUTSIDE our catalog is never persisted",
      !rows.some((r) => r.model_id === M_OFF_CATALOG)
    );
    const a = rows.find((r) => r.model_id === M_A);
    check(
      "USD/1M converts to µUSD/1M exactly ($0.75 → 750000, $2.40 → 2400000)",
      Number(a?.input_per_m_micro) === 750_000 && Number(a?.output_per_m_micro) === 2_400_000,
      JSON.stringify(a)
    );
    // The raw `sql\`current_date\`` value is the reason this suite exists — a
    // string that typechecked but landed as text/NULL would be invisible to tsc.
    const { rows: today } = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM provider_price_history
        WHERE model_id LIKE $1 AND observed_at = current_date`,
      [MINE]
    );
    check("observed_at is Postgres's current_date, not the app clock", Number(today[0]?.n) === 2);

    // Append-only: a second sweep the same day (restart, manual run) must not
    // rewrite the day's observation even when the live price has moved.
    const moved = new Map(pricing);
    moved.set(M_A, { inputPerMillion: 99, outputPerMillion: 99 });
    await recordPriceHistory(cfg, moved);
    const { rows: after } = await pool.query<{ n: string; v: string }>(
      `SELECT COUNT(*) AS n, MAX(input_per_m_micro)::text AS v
         FROM provider_price_history WHERE model_id = $1`,
      [M_A]
    );
    check("a same-day re-run is a no-op (PK, not app-side dedup)", Number(after[0]?.n) === 1);
    check("the FIRST observation of a day stands — history is never rewritten", Number(after[0]?.v) === 750_000);

    // The prune, in the shape it actually runs: a row just past the retention
    // window goes, a row just inside it stays.
    await pool.query(
      `INSERT INTO provider_price_history (observed_at, model_id, input_per_m_micro, output_per_m_micro)
       VALUES (current_date - $2::int, $1, 1, 1), (current_date - $3::int, $1, 2, 2)`,
      [`phist-old-${RUN}`, PRICE_HISTORY_RETENTION_DAYS + 1, PRICE_HISTORY_RETENTION_DAYS - 1]
    );
    await recordPriceHistory(cfg, pricing);
    const { rows: pruned } = await pool.query<{ input_per_m_micro: string }>(
      `SELECT input_per_m_micro FROM provider_price_history WHERE model_id = $1`,
      [`phist-old-${RUN}`]
    );
    check(
      `prunes past ${PRICE_HISTORY_RETENTION_DAYS} days and keeps the day inside it`,
      pruned.length === 1 && Number(pruned[0]?.input_per_m_micro) === 2,
      JSON.stringify(pruned)
    );
  } finally {
    // Not user-keyed → nothing in the shared delete list to call. Scoped to this
    // run's own model ids, so a concurrent run (or the dev DB's real rows from
    // the margin sweep) is never touched.
    await pool.query(`DELETE FROM provider_price_history WHERE model_id LIKE $1`, [MINE]).catch(() => {});
    await pool.query(`DELETE FROM provider_price_history WHERE model_id = $1`, [`phist-old-${RUN}`]).catch(() => {});
    await pool.end().catch(() => {});
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}

void main();
