// The market-tracking cost basis — the human side of the nightly cost refresh
// (docs/operations/provider-selection.md §5; src/lib/inference/cost-auto.ts).
//
//   npm run cost:auto -- --list              # every applied auto cost + the latest observation
//   npm run cost:auto -- --run [model]       # one refresh now, against the live roster
//   npm run cost:auto -- --reset [model]     # drop the applied row(s): the estimate falls back to YAML
//
// A change lands within CHAR_MODELS_RELOAD_TTL_MS on every replica — the
// catalog loader's cache key carries the latest auto-cost write.
//
// Image models ride the same three verbs (src/lib/images/image-cost-auto.ts —
// Venice's published per-image price): --list shows them, --run refreshes them,
// --reset [model] drops them (the YAML image price stands again).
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
  const ia = await import("../src/lib/images/image-cost-auto.ts");
  const model = positionals[0];
  if (args.reset) {
    const n = await ca.resetAutoCost(model);
    const ni = await ia.resetImageAutoCost(model);
    console.log(`reset ${n} auto-cost row(s) + ${ni} image row(s)${model ? ` for ${model}` : ""} — the YAML price stands again`);
    return;
  }
  if (args.run) {
    const img = await ia.refreshImageAutoCosts();
    console.log(`images: ${img.ok ? "refreshed" : "FAILED"} ${img.models} Venice model(s)`);
    for (const c of img.changes) console.log(`  ${c.action.padEnd(6)} ${c.model}: ${usd(c.fromMicro)} → ${usd(c.toMicro)} per image`);
    for (const m of img.missing) console.log(`  skip   ${m}: Venice lists no flat per-image price`);
    const res = await ca.refreshAutoCosts(model ? { only: model } : {});
    console.log(`${res.ok ? "refreshed" : "FAILED"} ${res.backends} backend(s)`);
    for (const c of res.changes)
      console.log(`  ${c.action.padEnd(6)} ${c.model} (${c.backendModel}): ${fmt(c.from)} → ${fmt(c.to)}`);
    for (const s of res.skipped) if (s.reason !== "not_openrouter") console.log(`  skip   ${s.model} (${s.backendModel}): ${s.reason}`);
    if (!res.changes.length) console.log("  no change");
    return;
  }
  const imgRows = Object.entries(await ia.readImageAutoCosts({ fresh: true }));
  for (const [id, r] of imgRows) {
    const pending = r.pendingLowerSince ? `  lower pending since ${r.pendingLowerSince.slice(0, 10)}` : "";
    console.log(`${id} (venice:${r.checkpoint})  cost ${usd(r.costMicro)}/image  observed ${usd(r.observedMicro)}  applied ${r.appliedAt.slice(0, 10)}${pending}`);
  }
  const rows = await ca.readAutoCosts();
  if (!rows.length && !imgRows.length) {
    console.log("no applied auto costs — every estimate is its YAML price");
    return;
  }
  for (const r of rows) {
    const pending = r.pendingLowerSince ? `  lower pending since ${r.pendingLowerSince.slice(0, 10)}` : "";
    console.log(`${r.modelId} (${r.backendModel})  cost ${fmt(r.cost)}  observed ${fmt(r.observed)}  applied ${r.appliedAt.slice(0, 10)}${pending}`);
  }
}

const usd = (micro: number | null) => (micro == null ? "—" : `$${micro / 1_000_000}`);
const fmt = (p: { inputPerMillion: number; outputPerMillion: number } | null) =>
  p ? `$${Number(p.inputPerMillion.toFixed(6))}/$${Number(p.outputPerMillion.toFixed(6))}` : "—";

main()
  .catch((e) => {
    console.error(e);
    process.exit(2);
  })
  .finally(() => process.exit());
