// Host survey for a managed catalog model — step 1 of docs/operations/provider-selection.md.
//
//   npm run provider:survey                              # audit every PINNED / policy-routed backend
//   npm run provider:survey -- deepseek/deepseek-v4-pro-0813   # full table for one model
//
// Pulls OpenRouter's per-ENDPOINT metadata (the model-level /models row is a
// point estimate across ~20 hosts — that is the whole reason this exists) through
// the ONE reader the deploy gate and the host-health sweep share
// (src/lib/inference/openrouter-endpoints.ts), and prints the columns the two
// provider surveys had to hand-assemble:
//
//   list $/M     UNDISCOUNTED, and the WORST leg across `pricing.overrides` —
//                DeepSeek prices by UTC hour (6 overrides, $0.66 ↔ $1.32, a 2×
//                swing). `pricing.prompt` alone is whatever this minute costs.
//   ctx / maxout the two ceilings. maxout spans 4K (Mancer) to 944K on hosts of
//                the SAME model; check:catalog warns below the reply ceiling.
//   stop         we send stop strings every chat turn (chat-inference.ts) —
//                under require_parameters a host without them is not routed to.
//   struct       `structured_outputs`, per HOST — what a structured task needs.
//   up30/1d, lat OpenRouter's own uptime + latency percentiles. These need a
//                KEY (null unauthenticated); n is far larger than any probe.
//   elig         ✓ when the host is eligible under the backend's EFFECTIVE
//                routing (routing-policy.ts deriveRouting: policy + declared +
//                max_price from the estimate) in the shape named in the header;
//                otherwise the reason it fell out. Same derivation as
//                check:catalog, minus DB quarantines.
//   zdr          ✓ when the host is a STRICT zero-data-retention endpoint
//                (OpenRouter /api/v1/endpoints/zdr, `safety_retention: false`)
//                — what a PRIVATE chat turn (`zdr: true`) may route to; "?" when
//                the ZDR roster could not be read. The footer says whether the
//                model is private-eligible (≥1 host both ✓ elig and ✓ zdr).
//
// ADVISORY, read-only, exit 0 always. `check:catalog` is the deploy gate; this
// is the instrument you point at a model before you pin one.
import { readFileSync } from "node:fs";
import { register } from "node:module";
import yaml from "js-yaml";

register("./ts-resolve-hook.mjs", import.meta.url);
const { fetchEndpoints, fetchZdrEndpoints } = await import("../src/lib/inference/openrouter-endpoints.ts");
const { deriveRouting, eligibleHosts, deadPins, costBasisFromRoster, zdrHostsForBackend, REQUEST_SHAPES } = await import("../src/lib/inference/routing-policy.ts");

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const shapeArg = (process.argv.find((a) => a.startsWith("--shape=")) ?? "").slice("--shape=".length);
const SHAPE = REQUEST_SHAPES.includes(shapeArg) ? shapeArg : "chat";
const path = process.env.CHAR_MODELS_CONFIG || "data/char-models.yaml";

let catalog = [];
let credentials = {};
try {
  const doc = yaml.load(readFileSync(path, "utf8")) ?? {};
  catalog = Array.isArray(doc.catalog) ? doc.catalog : [];
  credentials = doc.credentials ?? {};
} catch {
  if (args.length === 0) {
    console.error(`No catalog at ${path} and no model id given.\n  npm run provider:survey -- <openrouter/model-id>`);
    process.exit(0);
  }
}

const orKey =
  process.env.OPENROUTER_MANAGED_KEY ||
  Object.values(credentials).find((c) => c?.provider === "openrouter" && c?.apiKey)?.apiKey;
if (!orKey) console.warn("⚠ no OPENROUTER_MANAGED_KEY — uptime and latency come back null unauthenticated.\n");

/** slug → headquarters country, from /api/v1/providers (also carries ToS +
 *  privacy URLs — the doc's jurisdiction gate reads those by hand). */
let hqBySlug = null;
async function providerHq() {
  if (hqBySlug) return hqBySlug;
  hqBySlug = new Map();
  try {
    const res = await fetch("https://openrouter.ai/api/v1/providers", {
      headers: orKey ? { Authorization: `Bearer ${orKey}` } : {},
      signal: AbortSignal.timeout(20000),
    });
    const json = await res.json();
    for (const p of json.data ?? []) hqBySlug.set(String(p.slug), p.headquarters ?? "?");
  } catch {
    /* advisory column; leave the map empty */
  }
  return hqBySlug;
}

/** The strict-ZDR roster (one ~1 MB public read per run), or null if unreadable. */
let zdrIndex;
async function zdrRoster() {
  if (zdrIndex !== undefined) return zdrIndex;
  const res = await fetchZdrEndpoints();
  if (!res.ok) console.warn(`⚠ ZDR roster unreadable (${res.error}) — zdr column shows "?".`);
  zdrIndex = res.ok ? res.byModel : null;
  return zdrIndex;
}

const n = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v).toFixed(d) : "—");
const flag = (ok) => (ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m");
const REASON = {
  ignored: "ignored",
  not_in_only: "not in only",
  not_in_order: "not in order",
  context_too_small: "ctx<declared",
  missing_parameter: "missing param",
  over_max_price: "over max_price",
};

/** One model's table. `backend` = the catalog backend (declared prefs + the
 *  model's estimate feed the routing derivation); absent for a bare model id. */
async function survey(modelId, { model = null, backend = null, label = "" } = {}) {
  const hq = await providerHq();
  const res = await fetchEndpoints(modelId, { apiKey: orKey });
  if (!res.ok) {
    console.log(`\n${label || modelId}: could not read endpoints — ${res.error}\n`);
    return;
  }
  const rows = [...res.endpoints].sort((a, b) => (a.latencyP50Ms ?? 1e9) - (b.latencyP50Ms ?? 1e9));
  const declared = backend?.providerPrefs && typeof backend.providerPrefs === "object" ? backend.providerPrefs : undefined;
  const pin = Number(model?.price?.inputPerMillion);
  const pout = Number(model?.price?.outputPerMillion);
  const estimate = Number.isFinite(pin) && Number.isFinite(pout) ? { inputPerMillion: pin, outputPerMillion: pout } : undefined;
  const routing = deriveRouting({ declared, estimate, quarantined: [] });
  const declaredCtx = Number(model?.contextWindow) > 0 ? Number(model.contextWindow) : undefined;
  const eligibility = { shape: SHAPE, model: { reasoning: model?.reasoning === true, contextWindow: declaredCtx } };
  const { eligible, reasons } = eligibleHosts(rows, routing, eligibility);
  const eligibleTags = new Set(eligible.map((h) => h.tag));
  const pinnedNames = new Set([...(routing?.order ?? []), ...(routing?.only ?? [])]);
  const pinned = (r) => pinnedNames.has(r.tag) || pinnedNames.has(r.slug);
  const zdr = await zdrRoster();
  const zdrTags = new Set((zdr?.get(modelId) ?? []).map((h) => h.tag));
  const zdrCell = (r) => (zdr ? flag(zdrTags.has(r.tag)) : "?");

  console.log(`\n\x1b[1m${label || modelId}\x1b[0m  (${modelId})`);
  if (routing) {
    const bits = [];
    if (routing.order?.length) bits.push(`order=[${routing.order.join(", ")}]`);
    if (routing.only?.length) bits.push(`only=[${routing.only.join(", ")}]`);
    if (routing.ignore?.length) bits.push(`ignore=[${routing.ignore.join(", ")}]`);
    if (routing.sort) bits.push(`sort=${routing.sort}`);
    if (routing.requireParameters) bits.push("require_parameters");
    if (routing.dataCollection) bits.push(`data_collection=${routing.dataCollection}`);
    if (routing.maxPrice) bits.push(`max_price=$${routing.maxPrice.prompt}/$${routing.maxPrice.completion}`);
    bits.push(`allow_fallbacks=${routing.allowFallbacks ?? true}`);
    console.log(`  routing (shape ${SHAPE}): ${bits.join("  ")}${declaredCtx ? `  declared ctx=${declaredCtx}` : ""}`);
  } else {
    console.log(`  routing: none declared (policy OFF → the legacy global pin), shape ${SHAPE}`);
  }
  console.log(
    `  ${"host".padEnd(22)}${"hq".padEnd(4)}${"quant".padEnd(9)}${"list $/M in/out".padEnd(18)}${"ctx".padEnd(10)}${"maxout".padEnd(9)}${"up30/1d".padEnd(13)}${"lat p50/p90".padEnd(14)}${"tok/s".padEnd(7)}stop struct  zdr  elig`
  );
  for (const r of rows) {
    const mark = pinned(r) ? "\x1b[36m▸\x1b[0m " : "  ";
    const sp = r.supportedParameters;
    const elig = eligibleTags.has(r.tag) ? "\x1b[32m✓\x1b[0m" : `\x1b[33m${(reasons.get(r.tag) ?? []).map((x) => REASON[x] ?? x).join(",")}\x1b[0m`;
    const list = r.listWorst ? `${n(r.listWorst.prompt, 2)}/${n(r.listWorst.completion, 2)}${r.timeVarying ? "*" : ""}` : "—";
    console.log(
      `  ${mark}${r.tag.padEnd(20)}${String(hq.get(r.slug) ?? "?").padEnd(4)}${String(r.quantization ?? "?").padEnd(9)}${list.padEnd(18)}${String(r.contextLength ?? "—").padEnd(10)}${String(r.maxCompletionTokens ?? "—").padEnd(9)}${`${r.uptime30m != null ? n(r.uptime30m, 1) : "—"}/${r.uptime1d != null ? n(r.uptime1d, 1) : "—"}`.padEnd(13)}${`${n(r.latencyP50Ms)}/${n(r.latencyP90Ms)}`.padEnd(14)}${String(r.throughputP50 ?? "—").padEnd(7)}${flag(sp.includes("stop"))}    ${flag(sp.includes("structured_outputs"))}      ${zdrCell(r)}    ${elig}`
    );
  }
  if (rows.some((r) => r.timeVarying)) console.log("  * price varies by UTC hour/day (pricing.overrides) — the figure shown is the WORST slot.");

  const notes = [];
  for (const name of deadPins(rows, routing))
    notes.push(`DEAD PIN "${name}" — no such endpoint for this model; OpenRouter drops it silently.`);
  if (eligible.length < 2)
    notes.push(
      rows.length < 2
        ? `single-host model — an outage there is a total outage (P1).`
        : `only ${eligible.length} of ${rows.length} hosts eligible under this routing in the ${SHAPE} shape — check:catalog will fail the deploy (P1).`
    );
  for (const r of eligible) {
    if (r.uptime30m != null && r.uptime30m < 99) notes.push(`"${r.tag}" 30m uptime ${n(r.uptime30m, 1)}%.`);
    if (r.uptime1d != null && r.uptime1d < 99) notes.push(`"${r.tag}" 1-day uptime ${n(r.uptime1d, 1)}% — not a blip.`);
  }
  // The SAME basis the nightly cost refresh applies (cost-auto.ts) — never re-derive it here.
  const basis = costBasisFromRoster(rows, routing, eligibility, 3);
  if (basis)
    console.log(
      `  cost basis (per-leg max of the ${basis.k} cheapest eligible providers, undiscounted, worst slot): $${n(basis.cost.inputPerMillion, 2)}/$${n(basis.cost.outputPerMillion, 2)} per M (k-th: ${basis.host.tag})` +
        (estimate ? `   ·  estimate $${estimate.inputPerMillion}/$${estimate.outputPerMillion}` : "")
    );
  if (zdr) {
    // The SAME funnel the app's eligibility runs (routing-policy.ts) — a ZDR
    // host the routing excludes does not count.
    const reachable = zdrHostsForBackend(zdr, { model: modelId, routing }, eligibility.model);
    console.log(
      `  private chats: ${reachable.length ? `\x1b[32meligible\x1b[0m via ${reachable.map((h) => h.tag).join(", ")}` : "\x1b[33mNOT eligible\x1b[0m — no strict-ZDR host inside this routing"}`
    );
  }
  for (const t of notes) console.log(`  \x1b[33m⚠\x1b[0m ${t}`);
}

if (args.length > 0) {
  for (const id of args) await survey(id);
} else {
  for (const m of catalog) {
    for (const b of m.backends ?? []) {
      if (credentials[b.credential]?.provider !== "openrouter") continue;
      await survey(b.model, { model: m, backend: b, label: m.id });
    }
  }
}
console.log("");
