// The market-tracking cost basis — the human side of the nightly cost refresh
// (docs/operations/provider-selection.md §5; src/lib/inference/cost-auto.ts).
//
//   npm run cost:auto -- --list              # every applied auto cost + the latest observation
//   npm run cost:auto -- --run [model]       # one refresh now, against the live roster
//   npm run cost:auto -- --reset [model]     # drop the applied row(s): the estimate falls back to YAML
//
// A change lands within CHAR_MODELS_RELOAD_TTL_MS on every replica — the
// catalog loader's cache key carries the latest auto-cost write.
import { parseArgs } from "node:util";
import { ensureDatabaseUrl, loadEnvFile } from "./test-support.ts";

ensureDatabaseUrl();
loadEnvFile(".env.local");

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    list: { type: "boolean", default: false },
    run: { type: "boolean", default: false },
    reset: { type: "boolean", default: false },
  },
});

async function main() {
  const ca = await import("../src/lib/inference/cost-auto.ts");
  const model = positionals[0];
  if (args.reset) {
    const n = await ca.resetAutoCost(model);
    console.log(`reset ${n} auto-cost row(s)${model ? ` for ${model}` : ""} — the YAML price is the estimate again`);
    return;
  }
  if (args.run) {
    const res = await ca.refreshAutoCosts(model ? { only: model } : {});
    console.log(`${res.ok ? "refreshed" : "FAILED"} ${res.backends} backend(s)`);
    for (const c of res.changes)
      console.log(`  ${c.action.padEnd(6)} ${c.model} (${c.backendModel}): ${fmt(c.from)} → ${fmt(c.to)}`);
    for (const s of res.skipped) if (s.reason !== "not_openrouter") console.log(`  skip   ${s.model} (${s.backendModel}): ${s.reason}`);
    if (!res.changes.length) console.log("  no change");
    return;
  }
  const rows = await ca.readAutoCosts();
  if (!rows.length) {
    console.log("no applied auto costs — every estimate is its YAML price");
    return;
  }
  for (const r of rows) {
    const pending = r.pendingLowerSince ? `  lower pending since ${r.pendingLowerSince.slice(0, 10)}` : "";
    console.log(`${r.modelId} (${r.backendModel})  cost ${fmt(r.cost)}  observed ${fmt(r.observed)}  applied ${r.appliedAt.slice(0, 10)}${pending}`);
  }
}

const fmt = (p: { inputPerMillion: number; outputPerMillion: number } | null) =>
  p ? `$${Number(p.inputPerMillion.toFixed(6))}/$${Number(p.outputPerMillion.toFixed(6))}` : "—";

main()
  .catch((e) => {
    console.error(e);
    process.exit(2);
  })
  .finally(() => process.exit());
