// Pre-deploy validation for the managed model catalog (data/char-models.yaml).
// Its headline job: FAIL the deploy if a REASONING backend is missing a
// `reasoningReserveMultiplier`. Reasoning models bill hidden reasoning tokens as
// completion beyond max_tokens, so a turn's real cost can be 2–5× the visible
// output; without the multiplier the pre-flight reserve under-covers and a
// low-balance user can finish a turn negative. See docs/BILLING-RESERVE-AND-REASONING.md.
//
// Second job (2026-07-04): FAIL the deploy if a model flagged `structuredOutput: true`
// has an OpenRouter backend that does NOT actually support structured output. That
// flag routes memory extraction through the AI SDK generateObject path; a mis-flagged
// model 400s on the schema every turn — a HARD error that skips the refusal-escalation
// and only trips the circuit-breaker, so memory silently stops on that model. This is
// the preventive half of the Concern-9 hard-error work (the runtime breaker only
// *caps* the stall; this stops the mis-flag shipping). See
// docs/roadmap/memory-extraction-implementation-prompts.md (§1.2 gap-7 / §3.2).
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
// Fourth job (2026-08-05, audit F2): FAIL the deploy if a model's branded `price`
// is BELOW a backend's real cost on either leg (input or output, per 1M tokens) —
// a mispriced model loses money on EVERY turn it serves, silently. Cost source per
// backend: operator-declared `backends[].cost` (deterministic), else OpenRouter's
// published pricing (authoritative, from the same /models fetch); an unverifiable
// backend WARNs, never fails. Any backend counts — failover means any of them can
// serve the turn. Runtime twin: the `negative-margin` payment anomaly
// (src/lib/billing/wallet.ts applyLedger) catches what this static check can't.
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
//   This is the ONLY surviving copy of the reasoning name-regex (Item 13): it used
//   to be duplicated in src/lib/billing/char-catalog.ts as the BOOT backstop, where
//   a typo could refuse server startup. The boot gate now keys off the EXPLICIT
//   per-model `reasoning` flag instead; here the regex is a deploy-time advisory
//   behind the authoritative OpenRouter check. A model missing a multiplier is an
//   ERROR (detected OR flagged); a detected-but-unflagged model is a WARN (set the
//   flag so the boot backstop covers it).
//
// Read-only. Exit 1 if any ERROR (reasoning backend without a >1 multiplier).
// Exits 0 (nothing to check) when no catalog file exists — BYOK-only deploys.
import { readFileSync } from "node:fs";
import yaml from "js-yaml";

// `||` not `??`: deploy.sh passes CHAR_MODELS_CONFIG through unconditionally, so
// an env file that doesn't set it hands us "" — which is present-but-empty, and
// would resolve to readFileSync("") → the "no catalog" skip below.
const path = process.argv[2] || process.env.CHAR_MODELS_CONFIG || "data/char-models.yaml";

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

// PRIMARY signal — OpenRouter model metadata. Each entry carries both capabilities we
// validate: `reasoning` (for the reserve multiplier) and `structured` (for the
// structuredOutput flag).
async function loadOpenRouterMeta() {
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
        reasoning: sp.includes("reasoning") || sp.includes("include_reasoning"),
        // `structured_outputs` is the strict-json-schema signal our generateObject
        // path relies on; accept the looser `response_format` too so a borderline-
        // but-capable model isn't false-failed — only a model supporting NEITHER is
        // a clear mis-flag.
        structured: sp.includes("structured_outputs") || sp.includes("response_format"),
        // Real max context the backend accepts (§11.18) — the ceiling the declared
        // catalog contextWindow is cross-checked against. null when absent/garbage.
        contextLength: Number.isFinite(ctx) && ctx > 0 ? ctx : null,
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

async function main() {
  console.log(`\nValidating managed catalog: ${path}`);
  const or = await loadOpenRouterMeta();
  if (or.ok) console.log(`  ℹ OpenRouter metadata loaded (${or.map.size} models) — authoritative for openrouter backends.`);
  else warns.push(`OpenRouter API unreachable (${or.error}) — falling back to the static name list for ALL backends. Online re-verify before going live.`);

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
          }. Set it (e.g. 3) so the reserve covers reasoning tokens billed as completion. See docs/BILLING-RESERVE-AND-REASONING.md.`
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
      const known = []; // { backend, limit } for backends whose real limit we know
      for (const b of backends) {
        const cred = credentials[b?.credential];
        const provider = cred?.provider;
        const bm = b?.model ?? "";
        if (provider === "openrouter" && or.ok && or.map.has(bm)) {
          const lim = or.map.get(bm).contextLength;
          if (lim != null) known.push({ backend: bm, limit: lim });
          else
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
          `"${id}" declares contextWindow ${declared} but that EXCEEDS backend real limit(s): [${overs
            .map((k) => `${k.backend}=${k.limit}`)
            .join(
              ", "
            )}]. The effective ceiling (min across backends) is ${ceiling}. resolveContextWindow() TRUSTS the declared window, so we would compose to ${declared} tokens and the provider would reject the prompt (502 + a wasted wallet hold on a turn that can never fit). Lower contextWindow to ≤ ${ceiling}.`
        );
      } else if (known.length > 0) {
        const ceiling = Math.min(...known.map((k) => k.limit));
        oks.push(`"${id}" — contextWindow ${declared} fits every known backend (min real limit ${ceiling}).`);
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
      const losing = [];
      let verifiable = 0;
      for (const b of backends) {
        const cred = credentials[b?.credential];
        const bm = b?.model ?? "";
        let costIn = Number(b?.cost?.inputPerMillion);
        let costOut = Number(b?.cost?.outputPerMillion);
        let src = "declared cost";
        if (!Number.isFinite(costIn) || !Number.isFinite(costOut)) {
          const meta = cred?.provider === "openrouter" && or.ok ? or.map.get(bm) : undefined;
          if (meta && meta.promptPerMillion != null && meta.completionPerMillion != null) {
            costIn = meta.promptPerMillion;
            costOut = meta.completionPerMillion;
            src = "OpenRouter pricing";
          } else {
            warns.push(
              `"${id}" backend "${bm}" — no declared cost and no OpenRouter pricing; cannot verify the branded price covers this backend's cost.`
            );
            continue;
          }
        }
        verifiable++;
        if (priceIn < costIn || priceOut < costOut) {
          losing.push(`${bm} (${src}: in $${costIn}/M, out $${costOut}/M)`);
        }
      }
      if (losing.length > 0) {
        errors.push(
          `"${id}" branded price (in $${priceIn}/M, out $${priceOut}/M) is BELOW backend cost for [${losing.join(
            "; "
          )}] — every turn that backend serves LOSES money. Raise the price or fix the backend cost. Runtime backstop: the negative-margin payment anomaly (wallet.ts).`
        );
      } else if (verifiable > 0) {
        oks.push(
          `"${id}" — branded price clears cost on ${verifiable}/${backends.length} verifiable backend(s).`
        );
      }
    }
  }

  for (const o of oks) console.log(`  ✓ ${o}`);
  for (const w of warns) console.log(`  ⚠ ${w}`);
  for (const e of errors) console.log(`  ✗ ${e}`);

  if (errors.length) {
    console.error(
      `\n✗ catalog check FAILED: ${errors.length} error(s) — see the ✗ lines above (reasoning-reserve, structuredOutput capability, contextWindow vs backend limit, and/or branded price below backend cost).`
    );
    process.exit(1);
  }
  console.log(`\n✓ catalog OK — ${oks.length} check(s) passed, ${warns.length} warning(s).`);
  process.exit(0);
}

main().catch((e) => {
  console.error("catalog check error:", e);
  process.exit(1);
});
