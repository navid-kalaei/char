// Pre-deploy validation for the managed model catalog (data/char-models.yaml).
// Its headline job: FAIL the deploy if a REASONING backend is missing a
// `reasoningReserveMultiplier`. Reasoning models bill hidden reasoning tokens as
// completion beyond max_tokens, so a turn's real cost can be 2–5× the visible
// output; without the multiplier the pre-flight reserve under-covers and a
// low-balance user can finish a turn negative. See docs/architecture/billing-reserve-and-reasoning.md.
//
// Second job (2026-07-04): FAIL the deploy if a model flagged `structuredOutput: true`
// has an OpenRouter backend that does NOT actually support structured output. That
// flag routes memory extraction through the AI SDK generateObject path; a mis-flagged
// model 400s on the schema every turn — a HARD error that skips the refusal-escalation
// and only trips the circuit-breaker, so memory silently stops on that model. This is
// the preventive half of the Concern-9 hard-error work (the runtime breaker only
// *caps* the stall; this stops the mis-flag shipping). See
// docs/archive/memory/memory-extraction-implementation-prompts.md (§1.2 gap-7 / §3.2).
//
// Third job (§11.18): FAIL the deploy if a model declares a `contextWindow` LARGER
// than a backend can actually accept. resolveContextWindow() (src/lib/context-budget.ts)
// TRUSTS the declared window above every other signal, so the whole §11.3
// budget/clamp/overflow chain composes to exactly that number. A declared window
// above the backend's real `context_length` reproduces the pre-§11.3 failure: we
// compose to the declared size, the provider rejects the oversized prompt (502), and
// the user is shown "the AI provider is having trouble" for what is really our own
// misconfiguration — plus a wasted wallet HOLD on a turn that could never fit. The
// effective ceiling of a multi-backend model is the MINIMUM context_length across its
// backends (failover means the smallest one may serve the turn). Authoritative for
// openrouter backends only; an unknown/private backend WARNs, never fails.
//
// Fourth job (2026-08-05, audit F2): report when a model's branded `price` is
// BELOW a backend's real cost on either leg (input or output, per 1M tokens) — a
// mispriced model loses money on EVERY turn it serves, silently. Any backend
// counts — failover means any of them can serve the turn. Runtime twin: the
// `negative-margin` payment anomaly (src/lib/billing/wallet.ts applyLedger)
// catches what this static check can't.
//
// The margin check is SPLIT BY COST SOURCE (margin-integrity-plan.md P4 /
// price-drift.md §7 item 3), because the two sources have different authority:
//   • operator-declared `backends[].cost`  → ERROR, exit 1. Deterministic and
//     OURS: a price below a cost we declared is our own bug, and it is the same
//     rule mutateCatalog enforces on admin writes.
//   • OpenRouter's LIVE published pricing  → loud annotated WARN, exit 0. A
//     third party moved. Blocking `main`/a deploy on a vendor's pricing page is
//     an availability problem with a supply-chain shape — any OpenRouter host
//     could unilaterally stop us shipping a security fix. Runtime enforcement
//     is the per-debit negative-margin anomaly (wallet.ts) + the daily
//     realized-margin sweep (realized-margin-watch.ts) — the ledger side, where
//     price-drift.md §4 already says the real protection lives. That is exactly
//     what happened 2026-08-14: z-ai raised a price and `main` went red with no
//     commit.
//   • neither source available            → WARN (unverifiable), unchanged.
// Thin-but-positive margin is reported too (`--warn-below`, default MARGIN_WARN
// from src/lib/billing/margin-policy.ts). Honest about what that buys: the
// 2026-08-14 jump was +138% and cleared the band in ONE step, so the band
// catches CREEP, not JUMPS.
//
// Usage:
//   node scripts/check-catalog.mjs [path] [--warn-below=<x>]
//     path          default: $CHAR_MODELS_CONFIG or data/char-models.yaml
//     --warn-below  ratio under which a positive margin is still reported;
//                   default MARGIN_WARN, `0` turns the erosion band off.
//
// Reasoning detection:
//   • PRIMARY — OpenRouter /api/v1/models metadata: a model whose
//     `supported_parameters` includes "reasoning"/"include_reasoning" is a
//     reasoning model. Authoritative; used for openrouter-provider backends.
//   • FALLBACK — a curated name pattern, used for non-OpenRouter providers, when
//     the API is unreachable, or when a model isn't found in the API.
//   This is the ONLY surviving copy of the reasoning name-regex (Item 13): it used
//   to be duplicated in src/lib/billing/char-catalog.ts as the BOOT backstop, where
//   a typo could refuse server startup. The boot gate now keys off the EXPLICIT
//   per-model `reasoning` flag instead; here the regex is a deploy-time advisory
//   behind the authoritative OpenRouter check. A model missing a multiplier is an
//   ERROR (detected OR flagged); a detected-but-unflagged model is a WARN (set the
//   flag so the boot backstop covers it).
//
// Read-only. Exit 1 if any ERROR (reasoning backend without a >1 multiplier, a
// mis-flagged structuredOutput or vision capability, an adult-content model with
// a backend on a provider not verified adult_ok, a contextWindow above a
// backend's real limit, or a price below a DECLARED cost). A live-pricing
// violation never exits non-zero.
// Exits 0 (nothing to check) when no catalog file exists — BYOK-only deploys.
import { readFileSync } from "node:fs";
import { register } from "node:module";
import yaml from "js-yaml";
import { pathToFileURL } from "node:url";

// MARGIN_WARN is single-sourced from the app's margin policy (fragility rule 3 —
// the "2× house rule" used to live only in prose while every guard hard-coded
// break-even). Loading app TS from a .mjs needs the same resolve hook the
// `--import ./scripts/ts-register.mjs` runners use; register() only affects
// resolutions AFTER it runs, hence the dynamic import. Callers pass
// --disable-warning=MODULE_TYPELESS_PACKAGE_JSON like every other TS-loading
// script here.
register("./ts-resolve-hook.mjs", import.meta.url);
const { MARGIN_WARN } = await import("../src/lib/billing/margin-policy.ts");
// The routing POLICY (docs/operations/provider-selection.md §4) and the ONE
// /endpoints reader every host-level check shares with provider:survey and the
// host-health sweep. Derived here from the RAW yaml (no quarantines, no auto
// costs — this is a static check outside the app).
const { deriveRouting, eligibleHosts, deadPins, costBasisFromRoster, privateEligibleWith } = await import("../src/lib/inference/routing-policy.ts");
const { fetchEndpoints, fetchZdrEndpoints } = await import("../src/lib/inference/openrouter-endpoints.ts");
const { REPLY_TOKENS_CEILING } = await import("../src/lib/prompts/context-budget.ts");
// Provider content-policy classes (adult_ok / sfw_only / absent=unverified) —
// single-sourced from the app's provider catalog, same rule as MARGIN_WARN.
const { getProvider } = await import("../src/lib/connection/providers.ts");
// The code-shipped task seeds — what a FRESH environment's prompt rows are
// seeded from. Validated against the candidate YAML below (task-pin eligibility).
const { TASK_SEEDS } = await import("../src/lib/prompts/tasks.ts");

const args = process.argv.slice(2);
const warnBelowArg = args.find((a) => a.startsWith("--warn-below"));
// `--warn-below=1.5` or `--warn-below 1.5`. A non-numeric value falls back to
// the policy default rather than NaN-disabling the band (fragility rule 2's
// numEnv reasoning, applied to argv).
const warnBelowRaw = warnBelowArg?.includes("=")
  ? warnBelowArg.split("=")[1]
  : warnBelowArg
    ? args[args.indexOf(warnBelowArg) + 1]
    : undefined;
const parsedWarnBelow = Number(warnBelowRaw);
const WARN_BELOW =
  warnBelowRaw !== undefined && Number.isFinite(parsedWarnBelow) && parsedWarnBelow >= 0
    ? parsedWarnBelow
    : MARGIN_WARN;

// `||` not `??`: deploy.sh passes CHAR_MODELS_CONFIG through unconditionally, so
// an env file that doesn't set it hands us "" — which is present-but-empty, and
// would resolve to readFileSync("") → the "no catalog" skip below.
const path =
  args.find((a) => !a.startsWith("--") && a !== warnBelowRaw) ||
  process.env.CHAR_MODELS_CONFIG ||
  "data/char-models.yaml";

let raw;
try {
  raw = readFileSync(path, "utf8");
} catch {
  // A missing catalog is legitimately fine for a BYOK-only deploy — but it is
  // NOT fine for an env that sells managed inference, and skipping silently is
  // exactly how this gate stopped running: data/char-models.yaml is gitignored,
  // so a workflow deploy's fresh actions/checkout NEVER has it, and every
  // reasoning-reserve and negative-margin check below was quietly no-oping.
  // Managed inference is on iff OPENROUTER_MANAGED_KEY is set (deploy.sh reads
  // it out of the env file); CHAR_ENV present means this is a real deploy, not
  // a local/CI template check.
  const charEnv = (process.env.CHAR_ENV ?? "").trim();
  if (charEnv && (process.env.OPENROUTER_MANAGED_KEY ?? "").trim()) {
    console.error(
      `✗ no managed catalog at ${path}, but OPENROUTER_MANAGED_KEY is set for CHAR_ENV=${charEnv} — ` +
        `every reasoning-reserve, structured-output, context-window and margin check would be SKIPPED. ` +
        `Keep a copy outside the runner workdir and point deploy.sh's CATALOG_FILE at it ` +
        `(deployment.md §0b step 4), or unset OPENROUTER_MANAGED_KEY for a genuinely BYOK-only deploy.`,
    );
    process.exit(1);
  }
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

// A scaffolded catalog must not be deployable. An unfilled key is NOT caught by
// anything below: the live-pricing fetch just fails, and every check that needs
// it degrades to "unverifiable backend" — i.e. a placeholder credential would
// sail through as warnings and ship a catalog whose every managed call 401s at
// run time. Mirrors check-env.mjs's CHANGE_ME rule (CLAUDE.md: a new credential
// config ships WITH its pre-deploy validation), and runs BEFORE the network so
// the failure is deterministic and offline-reproducible.
const PLACEHOLDER = /CHANGE_ME|REPLACE_ME|<[^>]+>|^\s*$|^(x{3,}|\.{3,})$/i;
// The two catalogs name their key field differently — char is
// `credentials.<name>.apiKey` (an object), image is `credentials.novita` (the
// key STRING itself). The same asymmetry already bit .sops.yaml once, where a
// field-name regex left the image key in plaintext, so handle both shapes here
// rather than assuming the char one.
const credKey = (c) =>
  typeof c === "string" ? c : c && typeof c.apiKey === "string" ? c.apiKey : null;
const unfilled = Object.entries(credentials)
  .filter(([, c]) => {
    const key = credKey(c);
    return key !== null && PLACEHOLDER.test(key);
  })
  .map(([name]) => name);
if (unfilled.length > 0) {
  // NOT `path`: deploy.sh and the preflights invoke this through `sops
  // exec-file`, so `path` is a temp file like /var/folders/.../tmp-file — a
  // useless thing to tell someone to edit. Name the real, editable artifact.
  console.error(
    `✗ credential(s) still hold a placeholder key: ${unfilled.join(", ")} — fill them with ` +
      `'npm run catalog:edit -- data/<char|image>-models.<env>.enc.yaml'. Every provider call would fail at run time.`
  );
  process.exit(1);
}

// FAKE REDUNDANCY (A-3, 2026-08-16). Two credential NAMES holding one key is a
// lie that reads as failover: staging and production each carried `or-primary`,
// `or-secondary` and `openai-main` all pointing at the SAME OpenRouter key, so
// the catalog looked triple-provisioned while one revocation took down every
// model — and `openai-main` claimed OpenAI while being provider: openrouter.
// Nothing anywhere complained, which is why it survived for months. An ERROR,
// not a warning: it is deterministic and ours (the same bar as the placeholder
// rule above), the fix is a deletion, and there is no legitimate reason to name
// one key twice under the same provider and proxy. Two credentials that differ
// in provider or reverseProxy are NOT duplicates — same key, different route.
const seen = new Map();
const dupes = [];
for (const [name, c] of Object.entries(credentials)) {
  const key = credKey(c);
  if (key === null) continue;
  const route = `${typeof c === "string" ? "" : (c.provider ?? "")}${
    typeof c === "string" ? "" : (c.reverseProxy ?? "")
  }${key}`;
  const first = seen.get(route);
  if (first === undefined) seen.set(route, name);
  else dupes.push(`${name} = ${first}`);
}
if (dupes.length > 0) {
  console.error(
    `✗ credential(s) duplicate another entry's key on the same provider/proxy: ${dupes.join(", ")} — ` +
      `delete the duplicate, or give it a genuinely distinct key. A second NAME on one key is not a fallback: ` +
      `one revocation still takes down every backend that references either.`
  );
  process.exit(1);
}

const catalog = (cfg && Array.isArray(cfg.catalog) && cfg.catalog) || [];

// IMAGE catalog, hosted-API rows (venice / fal — image-provider-options.md):
// an enabled row needs its credential filled and free of paste artifacts
// (whitespace, quotes). Venice keys have no fixed public shape; fal keys are
// `<uuid>:<hex>`. The live halves: scripts/venice-preflight.mjs (deploy.sh);
// fal has none — its post-deploy check is the $1 eval smoke.
const HOSTED_IMAGE_KEY_RULES = {
  venice: { re: /^[A-Za-z0-9_-]{20,}$/, hint: "a bare token of 20+ letters/digits (no quotes/whitespace)" },
  fal: { re: /^[0-9a-f-]{36}:[0-9a-f]{32}$/i, hint: "<uuid>:<32 hex> — copy it from fal.ai/dashboard/keys" },
};
for (const [provider, rule] of Object.entries(HOSTED_IMAGE_KEY_RULES)) {
  const rows = catalog.filter((m) => m && m.enabled && m.backend && m.backend.provider === provider);
  if (rows.length === 0) continue;
  const credName = rows[0].backend.credential ?? provider;
  const key = credKey(credentials[credName]);
  if (key === null || PLACEHOLDER.test(key)) {
    console.error(
      `✗ ${rows.length} enabled ${provider} model(s) but credentials.${credName} is missing/placeholder — ` +
        `every render on those rows would 401. Fill it with 'npm run catalog:edit -- data/image-models.<env>.enc.yaml'.`
    );
    process.exit(1);
  }
  if (!rule.re.test(key)) {
    console.error(
      `✗ credentials.${credName} does not look like a ${provider} API key (expected ${rule.hint}, got ${key.length} chars` +
        `${/\s|['"]/.test(key) ? ", contains whitespace/quotes" : ""}) — a paste artifact; re-copy it.`
    );
    process.exit(1);
  }
}

// IMAGE catalog, runpod rows (runpod-image-generation.md §3.2): an enabled row
// needs the `runpod` credential in a Runpod key's full shape (a truncated or
// quoted paste is exactly what this catches) and an endpoint id the live
// preflight (scripts/runpod-preflight.mjs) can GET /health on. Deterministic
// and offline, like the placeholder rule above.
const RUNPOD_KEY_RE = /^rpa_[A-Za-z0-9]{32,}$/;
const RUNPOD_ENDPOINT_RE = /^[a-z0-9]{10,}$/;
const runpodRows = catalog.filter((m) => m && m.enabled && m.backend && m.backend.provider === "runpod");
if (runpodRows.length > 0) {
  const key = credKey(credentials[runpodRows[0].backend.credential ?? "runpod"]);
  if (key === null || PLACEHOLDER.test(key)) {
    console.error(
      `✗ ${runpodRows.length} enabled runpod model(s) but credentials.${runpodRows[0].backend.credential ?? "runpod"} is missing/placeholder — ` +
        `every serverless render would 401. Fill it with 'npm run catalog:edit -- data/image-models.<env>.enc.yaml'.`
    );
    process.exit(1);
  }
  if (!RUNPOD_KEY_RE.test(key)) {
    console.error(
      `✗ credentials.runpod does not look like a Runpod API key (expected rpa_ + 32+ alphanumerics, got ${key.length} chars` +
        `${/\s|['"]/.test(key) ? ", contains whitespace/quotes" : ""}) — a paste artifact; re-copy it from console.runpod.io/user/settings.`
    );
    process.exit(1);
  }
  const badEndpoint = runpodRows.filter((m) => !RUNPOD_ENDPOINT_RE.test(String(m.backend.endpointId ?? "")));
  if (badEndpoint.length > 0) {
    console.error(
      `✗ runpod model(s) ${badEndpoint.map((m) => m.id).join(", ")} have a missing/malformed backend.endpointId — ` +
        `it is the serverless endpoint id from 'runpodctl serverless list' (lowercase alphanumerics).`
    );
    process.exit(1);
  }
}

// An IMAGE catalog shares the credentials block above but nothing below it (no
// token legs, no OpenRouter metadata), so it stops here. Its margin ratio is
// enforced separately and structurally, by `assertLiveCostsMeasured` on the
// write path — this script exists for the one thing that check cannot see: a
// key that is syntactically fine and semantically a placeholder.
if (catalog.some((m) => m && m.priceMicroPerImage !== undefined)) {
  console.log(`✓ image catalog OK — ${catalog.length} model(s), credentials filled.`);
  process.exit(0);
}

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

// PRIMARY signal — OpenRouter model metadata. Each entry carries both capabilities we
// validate: `reasoning` (for the reserve multiplier) and `structured` (for the
// structuredOutput flag).
// Hoisted so the /endpoints fetcher (§11.18b) authenticates the same way the
// /models fetch does — OPENROUTER_MANAGED_KEY wins over the catalog's own key,
// mirroring catalog-reprice.ts (a catalog holding a PLACEHOLDER key, as the
// production scaffold does, otherwise fetches nothing and every check silently
// degrades to "unverifiable").
const orKey =
  process.env.OPENROUTER_MANAGED_KEY ||
  Object.values(credentials).find((c) => c && c.provider === "openrouter" && c.apiKey)?.apiKey;

async function loadOpenRouterMeta() {
  const key = orKey;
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
      const ctx = Number(m.context_length);
      // OpenRouter pricing is USD PER TOKEN (string) — convert to per-1M so it
      // compares directly against the catalog's price/cost fields. null when
      // absent, garbage, or negative ("-1" is OpenRouter's dynamic-pricing
      // sentinel — an unknown cost, not a real one; 0 is real: free models).
      const perMillion = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : null;
      };
      map.set(m.id, {
        // The model's REAL name, as its publisher states it ("AionLabs: Aion-2.0").
        // The display-name check below compares the catalog against this.
        name: typeof m.name === "string" ? m.name : null,
        reasoning: sp.includes("reasoning") || sp.includes("include_reasoning"),
        // `structured_outputs` is the strict-json-schema signal our generateObject
        // path relies on; accept the looser `response_format` too so a borderline-
        // but-capable model isn't false-failed — only a model supporting NEITHER is
        // a clear mis-flag.
        structured: sp.includes("structured_outputs") || sp.includes("response_format"),
        // Real max context the backend accepts (§11.18) — the ceiling the declared
        // catalog contextWindow is cross-checked against. null when absent/garbage.
        contextLength: Number.isFinite(ctx) && ctx > 0 ? ctx : null,
        // Vision: the model accepts image inputs (catalog `vision` cross-check).
        vision: Array.isArray(m.architecture?.input_modalities)
          ? m.architecture.input_modalities.includes("image")
          : null,
        // Real backend cost per 1M tokens (margin check, audit F2). null = unknown.
        promptPerMillion: perMillion(m.pricing?.prompt),
        completionPerMillion: perMillion(m.pricing?.completion),
      });
    }
    return { ok: true, map };
  } catch (e) {
    return { ok: false, error: e.message, map: new Map() };
  }
}

const errors = [];
const warns = [];
const oks = [];
// The LOUD warn bucket (P4): a real, verified margin problem that a third party
// caused. Rendered separately from the ordinary ⚠ noise and emitted as a GitHub
// Actions annotation when running in CI, so "not a build failure" doesn't mean
// "invisible". Never affects the exit code.
const marginWarns = [];

/**
 * §11.18b — what each SERVING HOST actually accepts for one model.
 *
 * The model-level `context_length` from /api/v1/models is the MAXIMUM across
 * hosts, so trusting it lets a declared window sail straight past the host that
 * would reject it: deepseek-v4-pro lists 1048576 while Together serves it at
 * 512000 and StreamLake at 1024000. With `allow_fallbacks` on (the managed
 * default, see buildModel in src/lib/inference/provider.ts) ANY of them can take
 * a turn, so the real ceiling is the MINIMUM across the hosts allowed to serve.
 *
 * Read through `fetchEndpoints` (src/lib/inference/openrouter-endpoints.ts) —
 * the same normalized `HostEndpoint` rows the survey and the sweep use, priced
 * at each host's WORST time-of-day slot. Cached per model id.
 */
const endpointCache = new Map();
async function loadEndpointLimits(modelId) {
  const hit = endpointCache.get(modelId);
  if (hit) return hit;
  const res = await fetchEndpoints(modelId, { apiKey: orKey, timeoutMs: 15000 });
  const result = res.ok
    ? { ok: res.endpoints.length > 0, endpoints: res.endpoints, error: null }
    : { ok: false, endpoints: [], error: res.error };
  endpointCache.set(modelId, result);
  return result;
}

/** The effective routing this backend will SEND — the raw yaml prefs through
 *  the same derivation the app runs at load (minus quarantines, which live in
 *  the DB this static check does not read). */
function routingFor(model, backend) {
  const pin = Number(model?.price?.inputPerMillion);
  const pout = Number(model?.price?.outputPerMillion);
  const estimate = Number.isFinite(pin) && Number.isFinite(pout) ? { inputPerMillion: pin, outputPerMillion: pout } : undefined;
  return deriveRouting({
    declared: backend?.providerPrefs && typeof backend.providerPrefs === "object" ? backend.providerPrefs : undefined,
    estimate,
    quarantined: [],
  });
}

/**
 * The request SHAPES a catalog model is used in — what `require_parameters`
 * holds its hosts to (routing-policy.ts REQUEST_PARAMS_BY_SHAPE): `chat` when
 * users can pick it or it is the default, `structured` when a structured task
 * pins it (TaskDef.structured) or it is the structured extraction model, else
 * `text_task` for any other task pin. Exported PURE for the unit test.
 */
function modelShapes(model, id, root, taskSeeds) {
  const shapes = new Set();
  if (model?.showToUsers !== false || root?.defaultModelId === id) shapes.add("chat");
  if (root?.summaryModelId === id) shapes.add("text_task");
  if (root?.extractionModelId === id) shapes.add(model?.structuredOutput === true ? "structured" : "text_task");
  for (const seed of Object.values(taskSeeds ?? {})) {
    if (seed?.model === id || (Array.isArray(seed?.fallbackModels) && seed.fallbackModels.includes(id)))
      shapes.add(seed.structured ? "structured" : "text_task");
  }
  return [...shapes];
}

/** "3 lack `stop`; 2 over max_price" — the reasons summary an ERROR line carries. */
function summarizeReasons(reasons) {
  const counts = new Map();
  for (const why of reasons.values()) for (const r of why) counts.set(r, (counts.get(r) ?? 0) + 1);
  const label = { ignored: "ignored", not_in_only: "outside `only`", not_in_order: "outside the closed `order`", context_too_small: "below the declared context window", missing_parameter: "missing a required parameter", over_max_price: "over max_price" };
  return [...counts].map(([r, n]) => `${n} ${label[r] ?? r}`).join("; ");
}

/**
 * Does the catalog's display name still make a TRUE claim about `upstream`?
 *
 * Exact match, or the upstream name with a trailing BUILD TAG dropped. That tag
 * is OpenRouter's disambiguator between same-family builds ("DeepSeek V4 Pro
 * 0423" sits beside "…0813"), not the publisher's product name — so showing
 * "DeepSeek V4 Pro" is accurate, and it STAYS accurate if the id is ever
 * repointed to a newer build of the same model, where a hard-coded "0423" would
 * quietly begin to lie. Nothing else is tolerated: a repin to a different model
 * family under the same catalog id is the claim this guard exists to catch.
 */
function nameMatchesUpstream(shown, upstream) {
  if (shown === upstream) return true;
  return shown === upstream.replace(/\s+\d{4}$/, "");
}

/**
 * The full string a user READS for a catalog model: its `name` plus the
 * `version` build-tag chip the pickers render beside it (CharModel.version).
 * That whole string is the claim, so it — not `name` alone — is what
 * {@link nameMatchesUpstream} must be given.
 */
function displayedName(model) {
  const name = typeof model?.name === "string" ? model.name : "";
  const version = typeof model?.version === "string" ? model.version.trim() : "";
  return version ? `${name} ${version}` : name;
}

/**
 * Which hosts may serve this backend under its routing — ignore / only / a
 * CLOSED order — with the parameter and price gates switched OFF, because this
 * is the set the declared contextWindow must clear (a host filtered by price
 * today can serve tomorrow when the estimate moves). Only an EXPLICIT
 * `allowFallbacks: false` narrows to the pinned `order`; buildModel sends
 * `allow_fallbacks: allowFallbacks ?? true`, so in every other case the whole
 * roster is reachable and the minimum across ALL of them is the honest ceiling.
 * Matches a pin by tag ("baseten/fp4") OR bare slug — the old slug-only match
 * silently certified a model-level MAX for any quantized pin.
 */
function servingHosts(endpoints, routing) {
  const open = { ...(routing ?? {}), requireParameters: false, maxPrice: undefined };
  const { eligible } = eligibleHosts(endpoints, open, { shape: "chat", model: {} });
  const pinned = Boolean(
    routing?.ignore?.length || routing?.only?.length || (routing?.order?.length && routing.allowFallbacks === false)
  );
  return { hosts: eligible, pinned };
}

async function main() {
  console.log(`\nValidating managed catalog: ${path}`);
  const or = await loadOpenRouterMeta();
  if (or.ok) console.log(`  ℹ OpenRouter metadata loaded (${or.map.size} models) — authoritative for openrouter backends.`);
  else warns.push(`OpenRouter API unreachable (${or.error}) — falling back to the static name list for ALL backends. Online re-verify before going live.`);
  console.log(`  ℹ host eligibility judged under the routing policy as the app will route; quarantines and auto costs (DB) are not visible here.`);

  for (const model of catalog) {
    const id = model?.id ?? "(unnamed)";
    const mult = Number(model?.reasoningReserveMultiplier);
    const hasMult = Number.isFinite(mult) && mult > 1;
    const backends = Array.isArray(model?.backends) ? model.backends : [];

    // The EXPLICIT per-model flag (Item 13) that the BOOT gate keys off. This
    // script is the authoritative deploy-time cross-check: it detects reasoning
    // backends independently (OpenRouter API → static name list) and reconciles
    // them against this flag.
    const flagged = model?.reasoning === true;

    const reasoningBackends = [];
    for (const b of backends) {
      const cred = credentials[b?.credential];
      const provider = cred?.provider;
      const bm = b?.model ?? "";
      let reasoning;
      if (provider === "openrouter" && or.ok && or.map.has(bm)) {
        reasoning = or.map.get(bm).reasoning; // authoritative
      } else {
        reasoning = matchesStatic(bm); // fallback (non-openrouter / API down / unknown id)
        if (provider === "openrouter" && or.ok && !or.map.has(bm)) {
          warns.push(`model "${id}" backend "${bm}" not found in OpenRouter's list — used the static name check (verify the model id).`);
        }
      }
      if (reasoning) reasoningBackends.push(bm);
    }
    const detected = reasoningBackends.length > 0;

    // A model needs a multiplier if a backend is DETECTED as reasoning OR the
    // operator flagged it. Missing multiplier is the ERROR (the reserve under-
    // covers); this fails the deploy — the authoritative gate the boot backstop
    // (flag-only) can't provide for unflagged models.
    if (detected || flagged) {
      const why = detected ? `reasoning backend(s) [${reasoningBackends.join(", ")}]` : `reasoning:true`;
      if (hasMult) {
        oks.push(`"${id}" — ${why} covered by reasoningReserveMultiplier=${mult}.`);
      } else {
        errors.push(
          `"${id}" has ${why} but reasoningReserveMultiplier is ${
            model?.reasoningReserveMultiplier ?? "unset"
          }. Set it (e.g. 3) so the reserve covers reasoning tokens billed as completion. See docs/architecture/billing-reserve-and-reasoning.md.`
        );
      }
      // ADVISORY (Item 13) — the boot gate (instrumentation.ts) is flag-driven, so
      // a detected-but-unflagged model gets NO boot-time backstop. Nudge the admin
      // to set the flag. Warning, never fatal (a false-positive name match must not
      // block a deploy — that footgun is why the regex left the boot path).
      if (detected && !flagged) {
        warns.push(
          `"${id}" looks like a reasoning model [${reasoningBackends.join(", ")}] but reasoning:true is NOT set — the boot-time reserve backstop keys off that flag, so set it to be covered without relying on this deploy check.`
        );
      }
    } else if (hasMult) {
      warns.push(`"${id}" sets reasoningReserveMultiplier=${mult} but no backend looks like a reasoning model and reasoning:true is unset — harmless, just over-holds credit.`);
    }

    // DISPLAY NAME vs the REAL model name (owner decision 2026-08-16: the name a
    // user reads must be the model's actual name — no branding, no rename). The
    // display name is the load-bearing claim: a picker entry reading "Char Prime"
    // tells a user we built something we did not, which is why the catalog was
    // renamed to the upstream names in the first place. That rename was a
    // hand-copy, and a hand-copy drifts — a repin to a different backend leaves
    // the old name sitting there, still making a claim, and nothing notices.
    //
    // Compared against the PRIMARY backend (lowest priority — the one that
    // normally serves, and so the one the name describes). WARN, never an error:
    // the authority here is a third party's metadata, and the file's rule is that
    // live OpenRouter data may not block a deploy (a vendor retitling a model
    // must not stop a security fix shipping). Same reasoning as the live-pricing
    // split above.
    const primary = backends
      .filter((b) => b && typeof b.model === "string")
      .sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0))[0];
    if (primary) {
      const cred = credentials[primary.credential];
      const upstream =
        cred?.provider === "openrouter" && or.ok ? (or.map.get(primary.model)?.name ?? null) : null;
      // What a user READS is the name plus the `version` chip rendered beside it
      // (CharModel.version), so the claim to check is the two joined — checking
      // `name` alone would let a wrong chip make a false statement unexamined.
      // Folding it in also makes this STRICTER wherever a version is set: the
      // trailing-build-tag tolerance below can no longer absorb the tag, so
      // "DeepSeek: DeepSeek V4 Flash" + "0731" must equal the upstream name
      // EXACTLY. That is what stops the two V4 Flash builds — which share a
      // `name` by design and differ only by chip — from both claiming to be the
      // same release.
      const shownName = typeof model?.name === "string" ? model.name : "";
      const shownVersion = typeof model?.version === "string" ? model.version.trim() : "";
      const shown = displayedName(model);
      if (upstream && !nameMatchesUpstream(shown, upstream)) {
        warns.push(
          `"${id}" displays the name "${shown}"${
            shownVersion ? ` (name "${shownName}" + version chip "${shownVersion}")` : ""
          } but its primary backend ${primary.model} is really called "${upstream}" (OpenRouter). The display name is what a user reads and what makes a claim — set name to the upstream name verbatim, or repin the backend.`
        );
      } else if (upstream) {
        oks.push(
          `"${id}" — display name matches the real model name upstream ("${upstream}"${
            shownVersion ? `, build tag shown as a version chip` : shown !== upstream ? `, build tag dropped` : ""
          }).`
        );
      }
    }

    // PROVIDER CONTENT POLICY (task→model→route hardening, 2026-08-16). A model
    // whose `content` is "adult" (the DEFAULT — this is an 18+ product) must have
    // EVERY backend on a provider verified `adult_ok`: an SFW-only provider
    // (OpenAI/Anthropic/Google/Azure) receiving explicit traffic — even via a
    // priority-3 fallback nobody remembers adding — is an account-ban risk on a
    // credential other features may depend on. Deterministic and ours (the policy
    // classes live in src/lib/connection/providers.ts), so an ERROR, offline-safe.
    // An UNVERIFIED provider (no contentPolicy) fails the same way: verify the
    // AUP and flip the flag, never default into compliance.
    const contentClass = model?.content === "clean" ? "clean" : "adult";
    if (contentClass === "adult") {
      const leaky = [];
      for (const b of backends) {
        const provider = credentials[b?.credential]?.provider;
        if (!provider) continue; // unknown credential — reported elsewhere
        const policy = getProvider(provider)?.contentPolicy;
        if (policy !== "adult_ok") leaky.push(`${b?.model ?? "?"} via ${provider} (${policy ?? "unverified"})`);
      }
      if (leaky.length > 0) {
        errors.push(
          `"${id}" carries adult content (content: "adult" is the default) but backend(s) [${leaky.join(
            "; "
          )}] sit on provider(s) not verified adult_ok. Remove the backend, move it to an adult_ok provider, ` +
            `or — only if this model provably never sees adult traffic — set content: "clean".`
        );
      } else if (backends.length > 0) {
        oks.push(`"${id}" — all backends on adult_ok providers (content: "${contentClass}").`);
      }
    }

    // VISION capability guard — same shape as structuredOutput below: a model
    // flagged vision:true feeds image inputs (image_screen / publish_screen);
    // an openrouter backend that authoritatively does NOT accept image input
    // would 400 every screen call, which FAILS CLOSED image generation and
    // publishing product-wide. Verified mismatch = ERROR; unverifiable = WARN.
    if (model?.vision === true) {
      const blind = [];
      let visionVerified = false;
      for (const b of backends) {
        const cred = credentials[b?.credential];
        const bm = b?.model ?? "";
        if (cred?.provider === "openrouter" && or.ok && or.map.has(bm)) {
          const v = or.map.get(bm).vision;
          if (v !== null) {
            visionVerified = true;
            if (v === false) blind.push(bm);
          }
        }
      }
      if (blind.length > 0) {
        errors.push(
          `"${id}" sets vision:true but OpenRouter reports backend(s) [${blind.join(", ")}] do not accept image input — ` +
            `a screen task pinned to this model would 400 every call and fail image generation/publishing CLOSED.`
        );
      } else if (visionVerified) {
        oks.push(`"${id}" — vision:true verified against OpenRouter input_modalities.`);
      } else {
        warns.push(
          `"${id}" sets vision:true but no backend could be verified against OpenRouter — confirm the backend really accepts image input.`
        );
      }
    }

    // structuredOutput capability guard (Concern-9 hard-error, preventive half).
    // A model flagged structuredOutput:true drives the generateObject extraction
    // path; if an openrouter backend authoritatively lacks structured-output support,
    // the schema request 400s every turn (a HARD error that only trips the breaker).
    // Catch the mis-flag before deploy. Only the OpenRouter API is authoritative here
    // (no static fallback list) — so an unverifiable backend WARNs, never fails.
    if (model?.structuredOutput === true) {
      const unsupported = [];
      let verified = false;
      for (const b of backends) {
        const cred = credentials[b?.credential];
        const bm = b?.model ?? "";
        if (cred?.provider === "openrouter" && or.ok && or.map.has(bm)) {
          verified = true;
          if (!or.map.get(bm).structured) unsupported.push(bm);
        }
      }
      if (unsupported.length > 0) {
        errors.push(
          `"${id}" sets structuredOutput:true but OpenRouter reports backend(s) [${unsupported.join(
            ", "
          )}] support NEITHER structured_outputs NOR response_format. Remove the flag or fix the model id — a mis-flag hard-errors extraction every turn and only trips the circuit-breaker (memory silently stops on that model).`
        );
      } else if (verified) {
        oks.push(`"${id}" — structuredOutput:true verified against OpenRouter supported_parameters.`);
      } else {
        warns.push(
          `"${id}" sets structuredOutput:true but no backend could be verified against OpenRouter (non-openrouter provider, API down, or id not found) — confirm the backend really supports structured output before relying on it.`
        );
      }
    }

    // contextWindow vs backend real limits (§11.18). The declared window is TRUSTED
    // by resolveContextWindow(); a value above a backend's real context_length makes
    // the composer build a prompt the provider will reject. Check it against the
    // MINIMUM real limit across the backends (any of them can serve a failover turn).
    // OpenRouter is the only authoritative source (same caveat as the reasoning check):
    // a backend it doesn't know WARNs; a declared-but-verifiable overflow is the ERROR.
    const declared = Number(model?.contextWindow);
    const hasDeclared = Number.isFinite(declared) && declared > 0;
    if (!hasDeclared) {
      warns.push(
        `"${id}" declares no contextWindow — the budget allocator falls back to the operator maxContextTokens ceiling for this model. Set it to the backend's real limit so the window tracks the model.`
      );
    } else {
      const known = []; // { backend, limit, detail } for backends whose real limit we know
      for (const b of backends) {
        const cred = credentials[b?.credential];
        const provider = cred?.provider;
        const bm = b?.model ?? "";
        if (provider === "openrouter" && or.ok && or.map.has(bm)) {
          // §11.18b — the ceiling is the SMALLEST host that may serve this
          // backend, not the model-level maximum. See loadEndpointLimits.
          const ep = await loadEndpointLimits(bm);
          const { hosts, pinned } = servingHosts(ep.endpoints, routingFor(model, b));
          const measured = hosts.filter((h) => h.contextLength != null);
          const lim = or.map.get(bm).contextLength;
          if (ep.ok && measured.length > 0) {
            const worst = measured.reduce((a, h) => (h.contextLength < a.contextLength ? h : a));
            known.push({
              backend: bm,
              limit: worst.contextLength,
              detail: `${worst.providerName}${pinned ? ", pinned" : " — allow_fallbacks"}`,
            });
          } else if (lim != null) {
            // Endpoints unreachable: fall back to the model-level number but SAY
            // SO. It is an upper bound, so a pass here is weaker than a real one
            // and must not read as a verified pass (fragility rule 7).
            known.push({ backend: bm, limit: lim, detail: "model-level MAX — per-host limits unavailable" });
            warns.push(
              `"${id}" backend "${bm}" — could not read per-host context limits (${ep.error ?? "no endpoints returned"}); fell back to the model-level context_length ${lim}, which is the MAXIMUM across hosts. A smaller serving host could still reject the prompt.`
            );
          } else
            warns.push(
              `"${id}" backend "${bm}" — OpenRouter reports no context_length; cannot verify the declared contextWindow ${declared} against it.`
            );
        } else {
          warns.push(
            `"${id}" backend "${bm}" not found in OpenRouter's list (unknown/private/non-openrouter) — cannot verify contextWindow ${declared} against it; confirm the backend really accepts ${declared} tokens.`
          );
        }
      }
      const overs = known.filter((k) => declared > k.limit);
      if (overs.length > 0) {
        const ceiling = Math.min(...known.map((k) => k.limit));
        errors.push(
          `"${id}" declares contextWindow ${declared} but that EXCEEDS what a serving host accepts: [${overs
            .map((k) => `${k.backend}=${k.limit} (${k.detail})`)
            .join(
              ", "
            )}]. The effective ceiling (smallest host that may serve) is ${ceiling}. resolveContextWindow() TRUSTS the declared window, so we would compose to ${declared} tokens and that host would reject the prompt (502 + a wasted wallet hold on a turn that can never fit). Lower contextWindow to ≤ ${ceiling}, or add the short-window hosts to providerPrefs.ignore (a denylist keeps fallbacks ON — provider-selection.md §4), or pin providerPrefs.order to hosts that carry the full window AND set allowFallbacks:false.`
        );
      } else if (known.length > 0) {
        const worst = known.reduce((a, k) => (k.limit < a.limit ? k : a));
        oks.push(
          `"${id}" — contextWindow ${declared} fits every host that may serve it (smallest: ${worst.limit}, ${worst.detail}).`
        );
      }
    }

    // ROUTING (docs/operations/provider-selection.md §3–§4; 2026-09-06). Per
    // OpenRouter backend, against the live roster: (1) a pinned name that is not
    // an endpoint of the model — OpenRouter drops it silently, and the 2026-09-06
    // audit found two; (2) fewer than TWO hosts eligible under the routing the
    // app will send, per request SHAPE (require_parameters holds a host to what
    // the shape carries; max_price to the estimate's ceiling) — P1, "two hosts,
    // always"; (3) a host whose output cap is below the reply ceiling; (4) an
    // estimate priced so low that max_price starves the model at its hosts'
    // worst hour. Quarantines live in the DB and are invisible here — the
    // runtime routing can only be NARROWER than what this certifies.
    {
      const declaredCtx =
        Number.isFinite(Number(model?.contextWindow)) && Number(model.contextWindow) > 0 ? Number(model.contextWindow) : undefined;
      const shapes = modelShapes(model, id, cfg, TASK_SEEDS);
      // A disabled row serves no traffic (resolution, task bindings and the boot
      // gate all refuse it), so live-roster drift on it warns instead of blocking
      // the deploy — and blocks again the moment the row is re-enabled.
      const routeErrors = routingFailureIsFatal(model) ? errors : warns;
      for (const b of backends) {
        const cred = credentials[b?.credential];
        const bm = b?.model ?? "";
        if (cred?.provider !== "openrouter" || !or.ok || !or.map.has(bm)) continue;
        const ep = await loadEndpointLimits(bm);
        if (!ep.ok) continue; // the contextWindow block already warned that the roster is unreadable
        const routing = routingFor(model, b);
        const closed = routing?.allowFallbacks === false;
        const roster = ep.endpoints.map((h) => h.tag).join(", ");

        const dead = deadPins(ep.endpoints, routing);
        if (dead.length) {
          const msg = `"${id}" backend "${bm}" pins [${dead.join(", ")}] but ${dead.length === 1 ? "that is not an endpoint" : "those are not endpoints"} of the model — OpenRouter drops an unknown name silently. Endpoints: ${roster}.`;
          if (closed) routeErrors.push(`${msg} With allowFallbacks:false the model has fewer live hosts than its pin claims.`);
          else warns.push(msg);
        }

        const hostModel = { reasoning: model?.reasoning === true, contextWindow: declaredCtx };
        const n = ep.endpoints.length;
        if (n < 2)
          warns.push(
            `"${id}" backend "${bm}" is a SINGLE-HOST model (${n} endpoint on OpenRouter) — an outage there is a total outage of the model (provider-selection.md P1).`
          );
        for (const shape of shapes) {
          const { eligible, reasons } = eligibleHosts(ep.endpoints, routing, { shape, model: hostModel });
          if (eligible.length < 2) {
            if (n >= 2)
              routeErrors.push(
                `"${id}" backend "${bm}" [${shape}] — ${eligible.length} of ${n} hosts eligible under its routing (${summarizeReasons(reasons)}). P1 "two hosts, always" is broken before a single turn: drop the parameter no host supports, raise the estimate (catalog:reprice), widen the pin, or move the model to a shape it is not used in.`
              );
            // A single-host model whose ONLY host is ineligible is not "thin", it
            // is DEAD in this shape — every request 404s at "Filter by Parameters"
            // / "Filter by Max Price" (measured 2026-09-06 on aion-labs/aion-3.0).
            else if (eligible.length === 0)
              routeErrors.push(
                `"${id}" backend "${bm}" [${shape}] — its only host is ineligible under its routing (${summarizeReasons(reasons)}): every ${shape} request 404s. A parameter miss on a single host has nothing to filter — set providerPrefs.requireParameters: false (data_collection/sort/max_price still apply); a price miss needs catalog:reprice.`
              );
          } else {
            oks.push(`"${id}" [${shape}] — ${eligible.length}/${n} hosts eligible under routing.`);
          }
          const smallOut = eligible.filter((h) => h.maxCompletionTokens != null && h.maxCompletionTokens < REPLY_TOKENS_CEILING);
          if (smallOut.length)
            warns.push(
              `"${id}" [${shape}] — ${smallOut.map((h) => `${h.tag}=${h.maxCompletionTokens}`).join(", ")} cap output BELOW the reply ceiling (${REPLY_TOKENS_CEILING}); the reply cap is clamped by /models top_provider, not by the serving host, so a "model max" reply can be cut or rejected there.`
            );
        }

        if (routing?.maxPrice) {
          // The same basis the nightly cost refresh applies (cost-auto.ts) —
          // judged on the YAML here; a running replica may already be auto-priced.
          const basis = costBasisFromRoster(ep.endpoints, routing, { shape: "chat", model: hostModel }, 3);
          if (basis && (routing.maxPrice.prompt < basis.cost.inputPerMillion || routing.maxPrice.completion < basis.cost.outputPerMillion)) {
            const k = basis.k;
            warns.push(
              `"${id}" YAML estimate is stale-LOW: max_price $${routing.maxPrice.prompt}/$${routing.maxPrice.completion} per M sits below ${k === 1 ? "its only eligible provider's" : `the per-leg max of its ${k} cheapest eligible providers'`} UNDISCOUNTED worst-slot list rate ($${basis.cost.inputPerMillion.toFixed(2)}/$${basis.cost.outputPerMillion.toFixed(2)}, ${basis.host.tag}) — ${k === 1 ? "the model has no host" : `fewer than ${k} providers stay`} under the ceiling at the most expensive hour. The nightly cost refresh (CHAR_COST_AUTO) raises the live estimate on its own; re-declare the YAML cost from \`npm run provider:survey\` + catalog:reprice so the fallback is right too.`
            );
          }
        }
      }
    }

    // Margin vs backend cost (audit F2). The branded price is what the user pays;
    // if it sits below a backend's real cost on EITHER leg, every turn that
    // backend serves loses money — and failover means ANY backend can serve.
    // Cost source per backend: operator-declared `cost` (offline, deterministic),
    // else OpenRouter's published pricing; neither → WARN (same precedent as the
    // reasoning/contextWindow checks: only a verifiable violation fails a deploy).
    const priceIn = Number(model?.price?.inputPerMillion);
    const priceOut = Number(model?.price?.outputPerMillion);
    if (!Number.isFinite(priceIn) || !Number.isFinite(priceOut)) {
      warns.push(
        `"${id}" has no usable price (inputPerMillion/outputPerMillion) — cannot margin-check it.`
      );
    } else {
      // Losing backends are bucketed BY COST SOURCE: declared → our bug (error),
      // live OpenRouter pricing → a vendor moved (loud warn). See the header.
      const losingDeclared = [];
      const losingLive = [];
      const thin = [];
      let verifiable = 0;
      for (const b of backends) {
        const cred = credentials[b?.credential];
        const bm = b?.model ?? "";
        // A cost block has exactly two keys; a third is a sibling YAML parked
        // under it. 2026-10-01: a `providerPrefs` nested under `cost` passed
        // this gate and routed nothing (sops re-emits comments two columns
        // deeper than keys, so copying a comment's indent lands one level deep).
        const extra = b?.cost && typeof b.cost === "object" ? Object.keys(b.cost).filter((k) => k !== "inputPerMillion" && k !== "outputPerMillion") : [];
        if (extra.length > 0) {
          errors.push(`"${id}" backend "${bm}" cost has unknown key(s) ${extra.join(", ")} — a mis-indented sibling (providerPrefs?) under cost is silently inert.`);
        }
        let costIn = Number(b?.cost?.inputPerMillion);
        let costOut = Number(b?.cost?.outputPerMillion);
        let declared = true;
        if (!Number.isFinite(costIn) || !Number.isFinite(costOut)) {
          const meta = cred?.provider === "openrouter" && or.ok ? or.map.get(bm) : undefined;
          if (meta && meta.promptPerMillion != null && meta.completionPerMillion != null) {
            costIn = meta.promptPerMillion;
            costOut = meta.completionPerMillion;
            declared = false;
          } else {
            warns.push(
              `"${id}" backend "${bm}" — no declared cost and no OpenRouter pricing; cannot verify the branded price covers this backend's cost.`
            );
            continue;
          }
        }
        verifiable++;
        const src = declared ? "declared cost" : "OpenRouter pricing";
        const detail = `${bm} (${src}: in $${costIn}/M, out $${costOut}/M)`;
        if (priceIn < costIn || priceOut < costOut) {
          (declared ? losingDeclared : losingLive).push(detail);
          continue;
        }
        // Erosion band: still profitable, but under the house warn multiple. A
        // zero-cost leg (free backend) is not a margin signal — skip it rather
        // than reporting Infinity, matching worstPriceCostRatio in margin-watch.
        if (WARN_BELOW <= 0) continue;
        const legs = [costIn > 0 ? priceIn / costIn : null, costOut > 0 ? priceOut / costOut : null].filter(
          (r) => r != null
        );
        if (legs.length === 0) continue;
        const ratio = Math.min(...legs);
        if (ratio < WARN_BELOW) thin.push(`${detail} → ${ratio.toFixed(2)}×`);
      }
      if (losingDeclared.length > 0) {
        errors.push(
          `"${id}" branded price (in $${priceIn}/M, out $${priceOut}/M) is BELOW a DECLARED backend cost for [${losingDeclared.join(
            "; "
          )}] — every turn that backend serves LOSES money, and the cost is one WE wrote down. Raise the price or fix the backend cost. Runtime backstop: the negative-margin payment anomaly (wallet.ts).`
        );
      }
      if (losingLive.length > 0) {
        marginWarns.push(
          `"${id}" branded price (in $${priceIn}/M, out $${priceOut}/M) is BELOW LIVE OpenRouter pricing for [${losingLive.join(
            "; "
          )}] — an upstream reprice, not a code regression, so this does NOT fail the build (P4). Reprice at /admin/char-models or pin a cheaper backend; the daily margin sweep enforces this in production.`
        );
      }
      if (thin.length > 0) {
        marginWarns.push(
          `"${id}" margin is THIN (under the ${WARN_BELOW}× house warn band) on [${thin.join(
            "; "
          )}] — still profitable, so this does not fail the build. Note: the band catches price CREEP, not a single jump.`
        );
      } else if (verifiable > 0 && losingDeclared.length === 0 && losingLive.length === 0) {
        oks.push(
          `"${id}" — branded price clears cost on ${verifiable}/${backends.length} verifiable backend(s).`
        );
      }
    }
  }

  // TASK-PIN ELIGIBILITY (task→model→route). TASK_SEEDS is what a FRESH
  // environment's prompt rows are seeded from — a catalog missing a seed-pinned
  // model ships a broken prompt spine out of the box (exactly how nightly CI
  // once failed: booted from a catalog without char-prime, every wand 503'd).
  // Screen pins additionally need vision + structuredOutput or every screen
  // call 400s and image generation / publishing fails CLOSED. The RUNTIME twin
  // of this check is /api/health prompts.unresolved/ineligible (admin repins
  // live in the DB, which this static check cannot see).
  {
    const byId = new Map(catalog.filter((m) => m && m.id).map((m) => [m.id, m]));
    const VISION_TASKS = new Set(["image_screen", "publish_screen"]);
    for (const [taskName, seed] of Object.entries(TASK_SEEDS)) {
      if (!byId.has(seed.model)) {
        errors.push(
          `task seed "${taskName}" pins model "${seed.model}", which this catalog does not carry — a fresh environment seeded from it fails that task on every call (503 prompt_unavailable). Add the model or change the seed pin.`
        );
        continue;
      }
      for (const fb of seed.fallbackModels) {
        if (!byId.has(fb)) {
          warns.push(`task seed "${taskName}" lists fallback "${fb}" not in this catalog — the fallback is dead on a fresh environment.`);
        }
      }
      if (VISION_TASKS.has(taskName)) {
        const m = byId.get(seed.model);
        if (!(m.vision === true && m.structuredOutput === true)) {
          errors.push(
            `task seed "${taskName}" pins "${seed.model}" but the model lacks vision:true + structuredOutput:true — the screen would 400 every call and image generation/publishing fails CLOSED. Set both flags (and verify with the OpenRouter checks above) or repin.`
          );
        }
      }
    }
    if (Object.keys(TASK_SEEDS).length > 0) {
      oks.push(`task seed pins checked against the catalog (${Object.keys(TASK_SEEDS).length} tasks).`);
    }
  }

  // PRIVATE-CHAT ELIGIBILITY — advisory only, never fails the deploy. A
  // private chat's managed turn routes with `zdr: true` on OpenRouter backends
  // only; a model with no strict-ZDR host inside its effective routing is
  // refused in private chats (409 model_unavailable_private). Same predicate
  // the app runs (routing-policy.ts privateEligibleWith), minus DB quarantines.
  {
    const zdr = await fetchZdrEndpoints();
    const visible = catalog.filter((m) => m && m.id && m.enabled !== false && m.showToUsers !== false);
    if (!zdr.ok) {
      console.log(`  ℹ private chats: ZDR roster unreadable (${zdr.error}) — eligibility not checked (the app fails closed: no managed model is private-eligible until it loads).`);
    } else {
      const yes = [];
      const no = [];
      for (const m of visible) {
        const backends = (Array.isArray(m.backends) ? m.backends : []).map((b) => ({ ...b, routing: routingFor(m, b) }));
        const ok = privateEligibleWith(
          { reasoning: m.reasoning === true, contextWindow: Number(m.contextWindow) > 0 ? Number(m.contextWindow) : undefined, backends },
          zdr.byModel,
          (b) => getProvider(credentials[b?.credential]?.provider)?.sdk === "openrouter"
        );
        (ok ? yes : no).push(m.id);
      }
      console.log(`  ℹ private chats (advisory): eligible [${yes.join(", ") || "none"}]; NOT eligible [${no.join(", ") || "none"}].`);
    }
  }

  for (const o of oks) console.log(`  ✓ ${o}`);
  for (const w of warns) console.log(`  ⚠ ${w}`);
  for (const w of marginWarns) {
    console.log(`  ⚠️ MARGIN: ${w}`);
    // GitHub renders ::warning:: in the job summary and next to the step, so a
    // non-blocking margin finding is still visible without reading the log.
    if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Catalog margin::${w}`);
  }
  for (const e of errors) console.log(`  ✗ ${e}`);

  if (errors.length) {
    console.error(
      `\n✗ catalog check FAILED: ${errors.length} error(s) — see the ✗ lines above (reasoning-reserve, structuredOutput/vision capability, provider content-policy, contextWindow vs backend limit, routing — a dead closed pin or fewer than two eligible hosts, and/or branded price below a DECLARED backend cost).`
    );
    process.exit(1);
  }
  const margin = marginWarns.length
    ? `, ${marginWarns.length} MARGIN warning(s) (live-pricing/erosion — non-blocking by design, the daily sweep enforces)`
    : "";
  console.log(
    `\n✓ catalog OK — ${oks.length} check(s) passed, ${warns.length} warning(s)${margin}.`
  );
  process.exit(0);
}

// Exported PURE so the pin logic has a unit test that needs no network
// (scripts/check-catalog-tests.mjs). It decides which hosts a declared
// contextWindow must clear, so a silent change here silently weakens the gate.
/** Whether a ROUTING failure on this row fails the deploy — enabled rows only,
 *  with the runtime's default (char-catalog.ts: absent `enabled` means true). */
function routingFailureIsFatal(model) {
  return model?.enabled !== false;
}

export { routingFailureIsFatal, servingHosts, nameMatchesUpstream, displayedName, modelShapes, summarizeReasons };

// Run only when invoked as the script, so importing it for the test above does
// not execute a whole catalog check (and call process.exit).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error("catalog check error:", e);
    process.exit(1);
  });
}
