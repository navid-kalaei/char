// Pre-deploy validation for the managed model catalog (data/char-models.yaml).
// Its headline job: FAIL the deploy if a REASONING backend is missing a
// `reasoningReserveMultiplier`. Reasoning models bill hidden reasoning tokens as
// completion beyond max_tokens, so a turn's real cost can be 2–5× the visible
// output; without the multiplier the pre-flight reserve under-covers and a
// low-balance user can finish a turn negative. See docs/BILLING-RESERVE-AND-REASONING.md.
//
// Usage:
//   node scripts/check-catalog.mjs [path]      (default: $CHAR_MODELS_CONFIG or data/char-models.yaml)
//
// Reasoning detection:
//   • PRIMARY — OpenRouter /api/v1/models metadata: a model whose
//     `supported_parameters` includes "reasoning"/"include_reasoning" is a
//     reasoning model. Authoritative; used for openrouter-provider backends.
//   • FALLBACK — a curated name pattern, used for non-OpenRouter providers, when
//     the API is unreachable, or when a model isn't found in the API.
//
// Read-only. Exit 1 if any ERROR (reasoning backend without a >1 multiplier).
// Exits 0 (nothing to check) when no catalog file exists — BYOK-only deploys.
import { readFileSync } from "node:fs";
import yaml from "js-yaml";

const path = process.argv[2] ?? process.env.CHAR_MODELS_CONFIG ?? "data/char-models.yaml";

let raw;
try {
  raw = readFileSync(path, "utf8");
} catch {
  console.log(`⊘ no managed catalog at ${path} — BYOK-only deploy, nothing to check.`);
  process.exit(0);
}

let cfg;
try {
  cfg = yaml.load(raw);
} catch (e) {
  console.error(`✗ ${path} is not valid YAML: ${e.message}`);
  process.exit(1);
}

const credentials = (cfg && cfg.credentials) || {};
const catalog = (cfg && Array.isArray(cfg.catalog) && cfg.catalog) || [];
if (catalog.length === 0) {
  console.log(`⊘ ${path} has no catalog models — nothing to check.`);
  process.exit(0);
}

// Curated fallback patterns for well-known reasoning families. Only consulted when
// the OpenRouter API can't answer (non-openrouter provider, API down, model not
// found). Conservative — a false positive only over-requires a multiplier (safe).
const STATIC_REASONING = [
  /(^|\/)o[134]([-.]|$)/i, // OpenAI o1 / o3 / o4
  /deepseek-?r1/i,
  /deepseek.*reasoner/i,
  /\bqwq\b/i,
  /qwen.*thinking/i,
  /aion-2/i, // aion-labs aion-2.x
  /magistral/i, // Mistral reasoning
  /[-/]r1\b/i,
  /\breasoner\b/i,
  /thinking/i,
];
const matchesStatic = (id) => STATIC_REASONING.some((re) => re.test(id));

// PRIMARY signal — OpenRouter model metadata.
async function loadOpenRouterReasoning() {
  const key =
    process.env.OPENROUTER_MANAGED_KEY ||
    Object.values(credentials).find((c) => c && c.provider === "openrouter" && c.apiKey)?.apiKey;
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const map = new Map();
    for (const m of json.data ?? []) {
      const sp = m.supported_parameters ?? [];
      map.set(m.id, sp.includes("reasoning") || sp.includes("include_reasoning"));
    }
    return { ok: true, map };
  } catch (e) {
    return { ok: false, error: e.message, map: new Map() };
  }
}

const errors = [];
const warns = [];
const oks = [];

async function main() {
  console.log(`\nValidating managed catalog: ${path}`);
  const or = await loadOpenRouterReasoning();
  if (or.ok) console.log(`  ℹ OpenRouter metadata loaded (${or.map.size} models) — authoritative for openrouter backends.`);
  else warns.push(`OpenRouter API unreachable (${or.error}) — falling back to the static name list for ALL backends. Online re-verify before going live.`);

  for (const model of catalog) {
    const id = model?.id ?? "(unnamed)";
    const mult = Number(model?.reasoningReserveMultiplier);
    const hasMult = Number.isFinite(mult) && mult > 1;
    const backends = Array.isArray(model?.backends) ? model.backends : [];

    const reasoningBackends = [];
    for (const b of backends) {
      const cred = credentials[b?.credential];
      const provider = cred?.provider;
      const bm = b?.model ?? "";
      let reasoning;
      if (provider === "openrouter" && or.ok && or.map.has(bm)) {
        reasoning = or.map.get(bm); // authoritative
      } else {
        reasoning = matchesStatic(bm); // fallback (non-openrouter / API down / unknown id)
        if (provider === "openrouter" && or.ok && !or.map.has(bm)) {
          warns.push(`model "${id}" backend "${bm}" not found in OpenRouter's list — used the static name check (verify the model id).`);
        }
      }
      if (reasoning) reasoningBackends.push(bm);
    }

    if (reasoningBackends.length > 0) {
      if (hasMult) {
        oks.push(`"${id}" — reasoning backend(s) [${reasoningBackends.join(", ")}] covered by reasoningReserveMultiplier=${mult}.`);
      } else {
        errors.push(
          `"${id}" has REASONING backend(s) [${reasoningBackends.join(", ")}] but reasoningReserveMultiplier is ${
            model?.reasoningReserveMultiplier ?? "unset"
          }. Set it (e.g. 3) so the reserve covers reasoning tokens billed as completion. See docs/BILLING-RESERVE-AND-REASONING.md.`
        );
      }
    } else if (hasMult) {
      warns.push(`"${id}" sets reasoningReserveMultiplier=${mult} but no backend looks like a reasoning model — harmless, just over-holds credit.`);
    }
  }

  for (const o of oks) console.log(`  ✓ ${o}`);
  for (const w of warns) console.log(`  ⚠ ${w}`);
  for (const e of errors) console.log(`  ✗ ${e}`);

  if (errors.length) {
    console.error(`\n✗ catalog check FAILED: ${errors.length} reasoning model(s) missing reasoningReserveMultiplier.`);
    process.exit(1);
  }
  console.log(`\n✓ catalog OK — ${oks.length} reasoning model(s) covered, ${warns.length} warning(s).`);
  process.exit(0);
}

main().catch((e) => {
  console.error("catalog check error:", e);
  process.exit(1);
});
