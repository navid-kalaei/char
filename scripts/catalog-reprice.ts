// Reprice a managed-model catalog to the house margin.
//
//   npm run catalog:reprice -- data/char-models.staging.enc.yaml           # preview
//   npm run catalog:reprice -- data/char-models.staging.enc.yaml --write   # apply
//
// MARGIN_TARGET (src/lib/billing/margin-policy.ts) is the ONE knob. This script
// is what makes it a knob rather than a comment: change the constant, run this,
// and every branded price in an env catalog moves to `MARGIN_TARGET × cost`,
// rounded UP to a dime by the same `suggestedPriceMicro` the sweep's remedy line
// and the admin UI quote. Without it, raising the target only changes what the
// guards COMPLAIN about while the shipped prices silently stay where they were.
//
// Prices deliberately do NOT float at runtime (price-drift.md §2 — a quoted
// price must hold for the user who was quoted it), so repricing is an operator
// action, and this is that action.
//
// Cost precedence is `resolveBackendCost`, the SAME resolver the catalog margin
// watch uses: an operator-DECLARED `backends[].cost` wins over live OpenRouter
// pricing. That matters — declared costs are the conservative, stable number,
// and pricing a catalog off a live rate that moved 3x in an hour (observed
// 2026-08-16) would bake a vendor's promotional discount into our sell price.
//
// Multi-backend models price off the MOST EXPENSIVE backend, not the pinned one:
// with `allow_fallbacks: true` any backend can serve the request, so pricing off
// the cheapest would sell under cost the moment routing fell over to another.
//
// Encrypted (.enc.yaml) input is read through `sops -d` and written back with
// `sops --encrypt --in-place`, so the credentials block stays ciphered and no
// plaintext is left behind.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import yaml from "js-yaml";
import { MARGIN_TARGET, suggestedPriceMicro } from "../src/lib/billing/margin-policy.ts";
import { MICRO_PER_USD } from "../src/lib/billing/usage-pricing.ts";

/** USD per 1M tokens for one leg of a backend's pricing. */
interface BackendPricing {
  inputPerMillion: number;
  outputPerMillion: number;
}

/** OpenRouter /models pricing is USD PER TOKEN (strings); "-1" is the
 * dynamic-pricing sentinel (unknown, not a real cost). */
function perMillion(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : null;
}

/** Fetch OpenRouter's published per-model pricing (per 1M tokens). Empty map on
 * any failure. Lived in margin-watch.ts until the catalog sweep was removed
 * (2026-08-17) — this script is now its only consumer. */
async function fetchOpenRouterPricing(apiKey?: string): Promise<Map<string, BackendPricing>> {
  const map = new Map<string, BackendPricing>();
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json: unknown = await res.json();
    const data = (json as { data?: unknown }).data;
    if (!Array.isArray(data)) return map;
    for (const m of data as Array<{ id?: unknown; pricing?: { prompt?: unknown; completion?: unknown } }>) {
      if (typeof m.id !== "string") continue;
      const input = perMillion(m.pricing?.prompt);
      const output = perMillion(m.pricing?.completion);
      if (input != null && output != null) map.set(m.id, { inputPerMillion: input, outputPerMillion: output });
    }
  } catch (err) {
    console.warn("[catalog-reprice] OpenRouter pricing fetch failed:", err);
  }
  return map;
}

const args = process.argv.slice(2);
const write = args.includes("--write");
const path = args.find((a) => !a.startsWith("--"));
if (!path) {
  console.error("usage: catalog:reprice -- <catalog.yaml|catalog.enc.yaml> [--write]");
  process.exit(1);
}
const encrypted = path.endsWith(".enc.yaml");

/** Minimal shapes — this script only touches prices, so it deliberately does not
 *  re-declare the full catalog type (fragility rule 11: one declaration). */
interface Backend {
  model: string;
  credential: string;
  cost?: { inputPerMillion: number; outputPerMillion: number };
}
interface Model {
  id: string;
  name?: string;
  price: { inputPerMillion: number; outputPerMillion: number };
  backends?: Backend[];
}
interface Catalog {
  credentials?: Record<string, { provider?: string; apiKey?: string }>;
  catalog?: Model[];
}

const raw = encrypted
  ? execFileSync("sops", ["-d", path], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 })
  : readFileSync(path, "utf8");
const cfg = yaml.load(raw) as Catalog;
const models = cfg.catalog ?? [];
if (models.length === 0) {
  console.log(`⊘ ${path} has no catalog models — nothing to reprice.`);
  process.exit(0);
}

// Live pricing only matters for backends with no declared cost. OPENROUTER_MANAGED_KEY
// wins over the file's own credential, mirroring check-catalog.mjs — without that
// override a catalog holding a PLACEHOLDER key (the production scaffold does)
// fetches nothing, and every model without a declared cost is silently reported
// "unpriceable" and left at its old price. Reading as "nothing to do" when the
// truth is "could not check" is the exact failure fragility rule 7 is about.
const orKey =
  process.env.OPENROUTER_MANAGED_KEY ||
  Object.values(cfg.credentials ?? {}).find((c) => c?.provider === "openrouter")?.apiKey;
const pricing = await fetchOpenRouterPricing(orKey);
if (pricing.size === 0) {
  console.error(
    `✗ no live OpenRouter pricing (key unusable or API unreachable). Models with a declared\n` +
      `  cost would still reprice, but the rest would be silently skipped — refusing to give you\n` +
      `  a half-repriced catalog. Set OPENROUTER_MANAGED_KEY=<a working key> and re-run.`
  );
  process.exit(1);
}

const usd = (micro: number): string => `$${(micro / MICRO_PER_USD).toFixed(2)}`;
let changed = 0;
let unpriceable = 0;
const rows: string[] = [];
const warnings: string[] = [];

for (const m of models) {
  // Worst-case across backends: see the header — allow_fallbacks means any of
  // them can serve, so the price has to clear the dearest one.
  let costIn: number | null = null;
  let costOut: number | null = null;
  let source = "";
  for (const b of m.backends ?? []) {
    const declared = b.cost;
    const live = pricing.get(b.model);
    const ci = declared ? declared.inputPerMillion : live?.inputPerMillion;
    const co = declared ? declared.outputPerMillion : live?.outputPerMillion;
    if (ci == null || co == null) continue;
    if (costIn == null || ci > costIn) {
      costIn = ci;
      source = declared ? "declared" : "live";
    }
    if (costOut == null || co > costOut) costOut = co;
  }
  if (costIn == null || costOut == null) {
    unpriceable += 1;
    rows.push(`  ⊘ ${m.id.padEnd(14)} no readable cost for any backend — left alone`);
    continue;
  }

  // A DECLARED cost is a dated measurement, and repricing multiplies it by
  // MARGIN_TARGET — so a stale declaration does not just mis-report margin, it
  // sets a wrong PRICE and charges users for it. Observed on 2026-08-16:
  // char-concept declared $0.50/$3.15 while glm-5.2 actually listed $0.308/$0.968,
  // which would have priced a "3x" model at 4.9x/9.8x of real cost. Warn on a
  // material gap in EITHER direction (under-declaring sells too cheap).
  if (source === "declared") {
    for (const b of m.backends ?? []) {
      const live = pricing.get(b.model);
      if (!b.cost || !live) continue;
      const drift = (declared: number, actual: number): number | null =>
        actual > 0 ? declared / actual : null;
      const dIn = drift(b.cost.inputPerMillion, live.inputPerMillion);
      const dOut = drift(b.cost.outputPerMillion, live.outputPerMillion);
      const off = (d: number | null): boolean => d != null && (d > 1.25 || d < 0.8);
      if (off(dIn) || off(dOut)) {
        warnings.push(
          `  ⚠ ${m.id}: declared cost for ${b.model} is $${b.cost.inputPerMillion}/$${b.cost.outputPerMillion} ` +
            `but it lists at $${live.inputPerMillion.toFixed(3)}/$${live.outputPerMillion.toFixed(3)} ` +
            `(${dIn?.toFixed(2)}× / ${dOut?.toFixed(2)}× of live). Re-measure before trusting this price — ` +
            `MARGIN_TARGET multiplies whatever is declared here.`
        );
      }
    }
  }

  const wantIn = suggestedPriceMicro(costIn);
  const wantOut = suggestedPriceMicro(costOut);
  const haveIn = Math.round(m.price.inputPerMillion * MICRO_PER_USD);
  const haveOut = Math.round(m.price.outputPerMillion * MICRO_PER_USD);
  const ratioIn = costIn > 0 ? haveIn / (costIn * MICRO_PER_USD) : Infinity;
  const ratioOut = costOut > 0 ? haveOut / (costOut * MICRO_PER_USD) : Infinity;

  // Only ever RAISE. A price above target is either a deliberate premium or a
  // cost that fell after we priced; dropping it would be an unrequested price
  // cut and would churn a number users have already been quoted.
  const newIn = Math.max(haveIn, wantIn);
  const newOut = Math.max(haveOut, wantOut);
  if (newIn === haveIn && newOut === haveOut) {
    rows.push(
      `  ✓ ${m.id.padEnd(14)} already ≥${MARGIN_TARGET}× (${ratioIn.toFixed(2)}× / ${ratioOut.toFixed(2)}×, ${source})`
    );
    continue;
  }
  changed += 1;
  rows.push(
    `  ↑ ${m.id.padEnd(14)} in ${usd(haveIn)}→${usd(newIn)}  out ${usd(haveOut)}→${usd(newOut)}` +
      `   (was ${ratioIn.toFixed(2)}× / ${ratioOut.toFixed(2)}×, cost ${source} ${usd(costIn * MICRO_PER_USD)}/${usd(costOut * MICRO_PER_USD)})`
  );
  m.price.inputPerMillion = newIn / MICRO_PER_USD;
  m.price.outputPerMillion = newOut / MICRO_PER_USD;
}

console.log(`\nReprice to ${MARGIN_TARGET}× — ${path}${write ? "" : "  (PREVIEW, no changes written)"}`);
console.log(rows.join("\n"));
if (warnings.length > 0) {
  console.log(`\nSTALE DECLARED COSTS — these set the price, so fix them first:`);
  console.log(warnings.join("\n"));
}
console.log(
  `\n${changed} model(s) would be raised, ${models.length - changed - unpriceable} already at target` +
    (unpriceable > 0 ? `, ${unpriceable} unpriceable` : "")
);

if (!write) {
  console.log(`\nRe-run with --write to apply, then commit the catalog.`);
  process.exit(0);
}
if (changed === 0) {
  console.log(`Nothing to write.`);
  process.exit(0);
}

// yaml.dump loses comments. The catalog files carry load-bearing ones (why a
// backend was chosen, what a measurement dated), so REWRITE THE PRICE LINES IN
// PLACE against the original text instead of re-serialising the document.
let out = raw;
for (const m of models) {
  const blockRe = new RegExp(
    `(- id:\\s*${m.id}\\b[\\s\\S]*?price:\\s*\\n\\s+inputPerMillion:\\s*)([0-9.]+)(\\s*\\n\\s+outputPerMillion:\\s*)([0-9.]+)`
  );
  // Never silently skip a model: a price left un-rewritten is a catalog that
  // claims to be at target and is not. The test is "did the block MATCH" — not
  // "did the text change": a model already at target rewrites to identical
  // bytes, and reading that as a failure aborted every run in which any OTHER
  // model needed raising (2026-09-05: "could not rewrite … char-deep" while
  // char-deep was untouched and two other rows were waiting).
  if (!blockRe.test(out)) {
    console.error(`✗ could not rewrite the price block for "${m.id}" — aborting, nothing written.`);
    process.exit(1);
  }
  out = out.replace(blockRe, (_all, p1: string, _i: string, p3: string, _o: string) =>
    `${p1}${m.price.inputPerMillion}${p3}${m.price.outputPerMillion}`
  );
}
writeFileSync(path, out, "utf8");
if (encrypted) execFileSync("sops", ["--encrypt", "--in-place", path], { stdio: "inherit" });
console.log(`✓ written${encrypted ? " and re-encrypted" : ""}: ${path}`);
console.log(`  Now run: npm run check:catalog -- ${path}`);
console.log(`  A DEPLOYED environment also needs: npm run catalog:seed -- --force (YAML is seed-only).`);
