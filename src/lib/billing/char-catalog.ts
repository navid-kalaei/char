// Char managed-inference catalog: the admin-defined set of BRANDED models a user
// can pick by selecting the "char" provider, plus the NAMED credentials those
// models route through. Config lives in a server-side YAML file (never served to
// the browser — keys stay here). Loaded + validated once, memoized; malformed
// config or a backend referencing an unknown credential fails LOUD on load.
//
// Each branded model carries an admin-set ALL-IN price (USD per 1M in/out
// tokens) and an ORDERED list of backends (credential-by-name + real model id +
// priority). The chat route resolves the branded model to its backends, tries
// them in priority order with failover, and bills the wallet at the branded
// price regardless of which backend served (see usage-pricing CatalogPrice and
// the chat route). Credentials are keyed by NAME so multiple keys for the SAME
// provider can coexist.

import { promises as fs } from "fs";
import path from "path";
import yaml from "js-yaml";
import {
  getProvider,
  OPENROUTER_DATA_COLLECTION,
  OPENROUTER_SORTS,
  type OpenRouterDataCollection,
  type OpenRouterProviderPrefs,
  type OpenRouterRouting,
  type OpenRouterSort,
} from "@/lib/connection/providers";
import { deriveRouting } from "@/lib/inference/routing-policy";
import { numEnv } from "@/lib/env-flags";
import type { CatalogPrice } from "@/lib/billing/usage-pricing";
import { estimatePriceFor } from "@/lib/billing/margin-policy";
import { resolveTokenizerId, TOKENIZER_IDS, type TokenizerId } from "@/lib/prompts/tokenizer";
import type { PublicCharModel } from "@/lib/validators";
// Cap shared with the budget-side clamp (context-budget.ts) — the two must agree,
// so the reasoning-multiplier ceiling lives in ONE place (audit #8).
import { MAX_REASONING_MULTIPLIER } from "@/lib/prompts/context-budget";
// At-rest AES-256-GCM (shared with lib/secrets.ts) — encrypts ONLY the
// credentials block of the stored catalog doc (item #17). Pure node leaf.
import { encryptString, decryptString } from "@/lib/crypto/secret-box";

/** The tokenizer ids a catalog `tokenizer` field may name (Item 13, SITE B).
 *  Re-exported (the list itself lives with the `TokenizerId` union it derives)
 *  so the admin edit route can validate the field against the same list. */
export { TOKENIZER_IDS };

// KNOWN BUILD WARNING, tolerated: this env-overridable runtime read (the file
// lives on the data volume, never in the bundle) is not statically traceable,
// so `next build` logs "Encountered unexpected file in NFT list" and traces
// broadly into the standalone output — cosmetic bloat, nothing breaks. Next's
// own suggested `path.join(/*turbopackIgnore: true*/ …)` annotation does NOT
// suppress it as of Next 16.2.9 (tried, both wrappings). Revisit on Next bumps.
const CONFIG_PATH =
  process.env.CHAR_MODELS_CONFIG ?? path.join(process.cwd(), "data", "char-models.yaml");

/** A provider API key, keyed by NAME, provisioned server-side only. */
export interface CharCredential {
  name: string;
  /** ST chat_completion_source id (must be a known id in lib/providers). */
  provider: string;
  apiKey: string;
  /** Optional OpenAI-compatible reverse proxy (only for proxyable providers). */
  reverseProxy?: string;
  proxyPassword?: string;
}

/** One routing target for a branded model: a credential + the real model id. */
export interface CharBackend {
  /** Name of a credential in `credentials`. */
  credential: string;
  /** The real upstream model id sent to the provider. */
  model: string;
  /** Lower = tried first. 1 = primary. */
  priority: number;
  /**
   * OPTIONAL operator-declared REAL upstream cost (USD per 1M in/out tokens) for
   * COGS/margin accounting — NOT the user price (that is the model's `price`). When
   * set, it is the base-cost source for a turn this backend served, so managed
   * margin no longer depends on name-sniffing the substring price table
   * (usage-pricing `quoteBaseCostMicro`). Omitted → the base cost falls back to the
   * provider's reported cost, else the substring table (Item 11). Never reaches the
   * browser.
   */
  cost?: CatalogPrice;
  /**
   * OPTIONAL per-backend OpenRouter serving-host preferences AS DECLARED by the
   * operator (YAML / admin) — order, ignore, quantization pin, allow-fallbacks,
   * and the policy overrides. Only meaningful on OpenRouter credentials; other
   * providers ignore it. See OpenRouterProviderPrefs in connection/providers.ts.
   * What a call actually SENDS is {@link routing}.
   */
  providerPrefs?: OpenRouterProviderPrefs;
  /**
   * The EFFECTIVE routing for this backend — `providerPrefs` after
   * `deriveRouting()` (routing-policy.ts) applied the routing policy, merged
   * quarantined hosts into `ignore`, and derived `maxPrice` from the model's
   * estimate. Computed at load time on BOTH catalog sources, so a replica that
   * fell back to the YAML still routes by policy. Undefined only when the
   * policy flag is off and nothing was declared (→ the legacy global pin).
   */
  routing?: OpenRouterRouting;
  /**
   * The market-tracking cost basis applied to this backend by the nightly cost
   * refresh (inference/cost-auto.ts; own table, survives a reseed). When any
   * backend carries one, the model's `price` (the ESTIMATE) is priced from the
   * dearest effective cost across backends instead of the YAML price.
   */
  autoCost?: AppliedAutoCost;
}

/** One applied auto-cost row as the catalog sees it. */
export interface AppliedAutoCost {
  cost: CatalogPrice;
  appliedAt: string;
}

/** A branded model the user sees and selects. */
export interface CharModel {
  id: string;
  name: string;
  /** OPTIONAL release/variant tag rendered as a dim chip BESIDE the name in the
   * pickers (e.g. "0423" for DeepSeek V4 Pro 0423). Kept out of `name` on
   * purpose: the picker row is one truncating line, so a version baked into the
   * string is the first thing cut — and two variants of one model then read as
   * the same entry. Display only; the id and the backend `model` are what route. */
  version?: string;
  description: string;
  enabled: boolean;
  /** Whether it appears in the user picker (still routable when false). */
  showToUsers: boolean;
  /** Admin-set ALL-IN price (USD per 1M tokens) — what the user pays. */
  price: CatalogPrice;
  /** Present when `price` was priced from a market-tracking cost
   *  (backends[].autoCost): the YAML price it superseded, for the admin card. */
  declaredPrice?: CatalogPrice;
  contextWindow?: number;
  /** Completion-reserve multiplier for REASONING models that bill reasoning
   * tokens as completion beyond max_tokens (so the pre-flight reserve covers the
   * extra). 1 = no change (default). Only widens the HOLD; the settle is always
   * the exact branded charge for real tokens. */
  reasoningReserveMultiplier?: number;
  /**
   * EXPLICIT "this backend is a reasoning model" flag (Item 13, SITE A). The BOOT
   * gate (findUnreservedReasoningModels → instrumentation.ts) keys off THIS flag,
   * not a name-sniffing regex, so a renamed/unknown reasoning model is covered iff
   * the operator says so — and a regex typo can no longer refuse server startup. A
   * reasoning model MUST also carry a `reasoningReserveMultiplier > 1` (else the
   * pre-flight HOLD under-covers the reasoning tokens billed as completion); the
   * boot gate is fatal on `reasoning: true` without that multiplier. The
   * authoritative deploy-time detector is still `npm run check:catalog` (OpenRouter
   * `supported_parameters`), which ALSO warns when a backend looks like reasoning
   * but this flag is unset. Default false. See docs/architecture/billing-reserve-and-reasoning.md.
   */
  reasoning?: boolean;
  /**
   * `false` ⇒ CHAT turns on this model are sent with the provider's reasoning
   * DISABLED (`reasoning:{enabled:false}`), and the reply cap / wallet hold /
   * timeout for those turns are computed as for a non-reasoning model (see
   * `forChatTurn`). Task runs (creator, studio, screens) are untouched — they
   * carry their own per-task `disableReasoning`. Default: reasoning stays on.
   *
   * Why this exists (2026-09-05, DeepSeek V4 Pro via OpenRouter): the model's
   * thinking length is NOT controllable — `reasoning.max_tokens` 100 still
   * produced 220–625 tokens, `effort` low/high changed nothing, and the two
   * combined are a 400. Thinking ate 400–850 of every reply budget (13/16
   * `length` cut-offs on long asks, 4 s to first token) and blind pairwise
   * judges scored replies with and without it 2–2. Off: 0/16 cut-offs, 0.9 s
   * TTFT, half the turn time, no hidden tokens billed. Measured with
   * `npm run prompt:ab`; survey doc deepseek-v4-pro-provider-survey-2026-09-05.md.
   */
  reasoningInChat?: boolean;
  /**
   * EXPLICIT tokenizer for this branded model (Item 13, SITE B). Managed turns
   * resolve their tokenizer from THIS field first, then fall back to name-sniffing
   * the primary backend's real model id, then to the char/4 heuristic — so a
   * branded id (which no name-sniffer recognises) no longer silently drops to
   * char/4 and skews the context budget + overflow margin. Set it to the REAL
   * backend tokenizer; it's an approximation when a model's failover backends use
   * different tokenizers (the primary backend is the reference). BYOK has no
   * catalog entry and keeps name-sniffing. See src/lib/tokenizer.ts.
   */
  tokenizer?: TokenizerId;
  defaultSampling?: { temperature?: number; topP?: number };
  /**
   * Opt this branded model into the memory extractor's STRUCTURED-OUTPUT path
   * (Concern 1) — forces a strict JSON schema instead of prompt-and-parse. Set it
   * ONLY when the real backend supports structured output AND its JSON/tool-mode
   * content filter is permissive enough for NSFW extraction (else a
   * `content_filter` makes extraction fail, holding the pointer). Default false =
   * the permissive free-text path. See src/lib/model-capabilities.ts.
   */
  structuredOutput?: boolean;
  /**
   * The content class of the traffic this model serves. `"adult"` (the DEFAULT —
   * this is an 18+ product; a model users chat with sees explicit content) means
   * EVERY backend must sit on a provider whose `contentPolicy` is `adult_ok`, or
   * `npm run check:catalog` fails the deploy: an SFW-only provider (OpenAI,
   * Google, Anthropic, Azure) receiving adult traffic — even via a priority-3
   * fallback nobody remembers — is an account-ban risk on a credential internal
   * tasks may depend on. `"clean"` is the explicit opt-out for a model whose
   * task provably never carries adult content.
   */
  content?: "adult" | "clean";
  /**
   * EXPLICIT vision capability — the model accepts image inputs. The eligibility
   * gate for vision tasks (image_screen / publish_screen pins must point at a
   * vision model; boot/health + check:catalog verify). Default false.
   */
  vision?: boolean;
  /** Backends sorted ascending by priority (primary first). */
  backends: CharBackend[];
}

/**
 * The catalog as PERSISTED in Postgres (item #17) — one singleton JSONB row.
 * Identical to the raw config object EXCEPT the secret `credentials` block is
 * replaced by `credentials_enc`: `encryptString(JSON.stringify(credentials))`.
 * The catalog/prices stay plaintext (non-secret); only the API keys are
 * encrypted at rest. Never projected to the browser. `fromStoredDoc`/`toStoredDoc`
 * convert to/from the plaintext raw object that `validateConfig` consumes.
 */
export interface StoredCatalogDoc {
  credentials_enc?: string;
  defaultModelId?: string;
  extractionModelId?: string;
  summaryModelId?: string;
  catalog: unknown[];
}

export interface CharConfig {
  credentials: Record<string, CharCredential>;
  /** Catalog id new/migrated users default to (else first enabled+shown). */
  defaultModelId?: string;
  /**
   * Catalog id of the DEDICATED memory-extraction model (Concern 3) — a cheap,
   * NSFW-tolerant, JSON-good model that runs extraction by default on managed
   * chats INSTEAD of the (premium, creative) turn model. Must reference an
   * enabled catalog entry; typically `showToUsers: false` (internal, not a chat
   * option). Unset → extraction reuses the turn model (prior behavior). The turn
   * model is always the escalation target on a refusal (see resolveExtractionModel
   * + entity-extraction's router).
   */
  extractionModelId?: string;
  /**
   * Catalog id of the DEDICATED rolling-summary model (audit S1) — the twin of
   * `extractionModelId` for the summariser. Unset → the summary runs on the
   * chat's own turn model (prior behavior, and the shipped default). The turn
   * model is always the escalation target on a refusal (see resolveSummaryModel
   * + chat-summarisation's router).
   */
  summaryModelId?: string;
  catalog: CharModel[];
}

// The ONLY catalog shape that may reach the browser — no backends, no keys — is
// `PublicCharModel`, the zod-derived type the client validates the response with
// (imported above; getPublicCatalog is the projection that produces it).

// --- validation -------------------------------------------------------------

function fail(msg: string): never {
  throw new Error(`Invalid char-models config: ${msg}`);
}

function asObject(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) fail(`${what} must be a mapping`);
  return v as Record<string, unknown>;
}

function asString(v: unknown, what: string): string {
  if (typeof v !== "string" || v.trim() === "") fail(`${what} must be a non-empty string`);
  return v;
}

function asPrice(v: unknown, what: string): CatalogPrice {
  const o = asObject(v, what);
  const input = Number(o.inputPerMillion);
  const output = Number(o.outputPerMillion);
  if (!Number.isFinite(input) || input < 0) fail(`${what}.inputPerMillion must be a number ≥ 0`);
  if (!Number.isFinite(output) || output < 0) fail(`${what}.outputPerMillion must be a number ≥ 0`);
  // A price block has exactly two keys. Anything else is almost certainly a
  // sibling that YAML indentation parked under it — a `providerPrefs` nested
  // under `cost` parsed clean and routed nothing (2026-10-01, the encrypted
  // catalogs: sops re-emits comments two columns deeper than the keys, so an
  // edit that copies a comment's indent lands one level too deep).
  const extra = Object.keys(o).filter((k) => k !== "inputPerMillion" && k !== "outputPerMillion");
  if (extra.length > 0) fail(`${what} has unknown key(s) ${extra.join(", ")} — a mis-indented sibling?`);
  return { inputPerMillion: input, outputPerMillion: output };
}

/** STRICT providerPrefs validation — operator-authored config, so a malformed
 * shape fails the load LOUD (a silently-dropped quantization pin would undo the
 * exact guarantee the field exists to give). */
function asProviderPrefs(v: unknown, where: string): OpenRouterProviderPrefs {
  const o = asObject(v, where);
  const strings = (raw: unknown, key: string): string[] | undefined => {
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw) || raw.some((s) => typeof s !== "string" || !s))
      fail(`${where}.${key} must be a list of non-empty strings`);
    return raw as string[];
  };
  const bool = (raw: unknown, key: string): boolean | undefined =>
    raw === undefined || raw === null
      ? undefined
      : raw === true || raw === false
        ? raw
        : fail(`${where}.${key} must be a boolean`);
  const oneOf = <T extends string>(raw: unknown, key: string, allowed: readonly T[]): T | undefined => {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "string" || !(allowed as readonly string[]).includes(raw))
      fail(`${where}.${key} must be one of ${allowed.join(", ")}`);
    return raw as T;
  };
  // `maxPrice` is deliberately NOT here: it is DERIVED from the model's estimate
  // by deriveRouting(), never authored — so the ceiling the router enforces and
  // the ceiling the charge clamps at cannot disagree.
  const ALLOWED = ["order", "only", "quantizations", "ignore", "allowFallbacks", "sort", "requireParameters", "dataCollection", "zdr"];
  for (const key of Object.keys(o))
    if (!ALLOWED.includes(key)) fail(`${where} has unknown key "${key}" (allowed: ${ALLOWED.join(", ")})`);
  const prefs: OpenRouterProviderPrefs = {
    order: strings(o.order, "order"),
    only: strings(o.only, "only"),
    quantizations: strings(o.quantizations, "quantizations"),
    ignore: strings(o.ignore, "ignore"),
    allowFallbacks: bool(o.allowFallbacks, "allowFallbacks"),
    sort: oneOf<OpenRouterSort>(o.sort, "sort", OPENROUTER_SORTS),
    requireParameters: bool(o.requireParameters, "requireParameters"),
    dataCollection: oneOf<OpenRouterDataCollection>(o.dataCollection, "dataCollection", OPENROUTER_DATA_COLLECTION),
    zdr: bool(o.zdr, "zdr"),
  };
  // Drop absent keys so the declared block round-trips (admin view, tests) as
  // exactly what the operator wrote.
  for (const key of Object.keys(prefs) as (keyof OpenRouterProviderPrefs)[])
    if (prefs[key] === undefined) delete prefs[key];
  if (Object.keys(prefs).length === 0) fail(`${where} is empty — omit the key instead`);
  return prefs;
}

/**
 * Inputs the routing derivation needs that are NOT in the raw config: the
 * quarantined host slugs and the applied auto costs per backend (the two
 * automation tables). Passed explicitly so a pure test can inject them.
 */
export interface RoutingInputs {
  /** Quarantined host slugs for (catalog model id, backend model id). */
  quarantined?: (modelId: string, backendModel: string) => readonly string[];
  /** The applied market-tracking cost for (catalog model id, backend model id). */
  autoCost?: (modelId: string, backendModel: string) => AppliedAutoCost | undefined;
}

function validateConfig(parsed: unknown, routingInputs?: RoutingInputs): CharConfig {
  const root = asObject(parsed, "config root");

  // Credentials.
  const credsRaw = asObject(root.credentials ?? {}, "credentials");
  const credentials: Record<string, CharCredential> = {};
  for (const [name, raw] of Object.entries(credsRaw)) {
    const o = asObject(raw, `credential "${name}"`);
    const provider = asString(o.provider, `credential "${name}".provider`);
    const providerDef = getProvider(provider);
    if (!providerDef) fail(`credential "${name}" references unknown provider "${provider}"`);
    if (!providerDef.secretKey)
      fail(`credential "${name}" provider "${provider}" has no API-key slot and can't hold a key`);
    credentials[name] = {
      name,
      provider,
      apiKey: asString(o.apiKey, `credential "${name}".apiKey`),
      reverseProxy: typeof o.reverseProxy === "string" ? o.reverseProxy : undefined,
      proxyPassword: typeof o.proxyPassword === "string" ? o.proxyPassword : undefined,
    };
  }

  // Catalog.
  const catalogRaw = root.catalog;
  if (!Array.isArray(catalogRaw)) fail("catalog must be a list");
  const seenIds = new Set<string>();
  const catalog: CharModel[] = (catalogRaw as unknown[]).map((raw, i) => {
    const o = asObject(raw, `catalog[${i}]`);
    const id = asString(o.id, `catalog[${i}].id`);
    if (seenIds.has(id)) fail(`duplicate catalog id "${id}"`);
    seenIds.add(id);
    const backendsRaw = o.backends;
    if (!Array.isArray(backendsRaw) || backendsRaw.length === 0)
      fail(`catalog "${id}" must list at least one backend`);
    const declaredPrice = asPrice(o.price, `catalog "${id}".price`);
    const parsedBackends = (backendsRaw as unknown[]).map((b, j) => {
      const bo = asObject(b, `catalog "${id}".backends[${j}]`);
      const credential = asString(bo.credential, `catalog "${id}".backends[${j}].credential`);
      if (!credentials[credential])
        fail(`catalog "${id}".backends[${j}] references unknown credential "${credential}"`);
      const priority = Number(bo.priority);
      const model = asString(bo.model, `catalog "${id}".backends[${j}].model`);
      const providerPrefs =
        bo.providerPrefs !== undefined && bo.providerPrefs !== null
          ? asProviderPrefs(bo.providerPrefs, `catalog "${id}".backends[${j}].providerPrefs`)
          : undefined;
      return {
        credential,
        model,
        priority: Number.isFinite(priority) ? priority : j + 1,
        // Optional real COGS for this backend (Item 11). Validated with the same
        // ≥0 price shape; absent → base cost falls back (provider-reported → table).
        cost:
          bo.cost !== undefined && bo.cost !== null
            ? asPrice(bo.cost, `catalog "${id}".backends[${j}].cost`)
            : undefined,
        providerPrefs,
        autoCost: routingInputs?.autoCost?.(id, model),
      };
    });
    // The ESTIMATE, parsed before routing: it is the basis of each backend's
    // derived price ceiling (routing.maxPrice). With a market-tracking cost on
    // any backend it is priced from the DEAREST effective cost (auto ?? declared)
    // across backends, so every backend's ceiling clears its own basis; else the
    // YAML price stands.
    const autoBasis = parsedBackends.some((b) => b.autoCost)
      ? parsedBackends.reduce<CatalogPrice | undefined>((acc, b) => {
          const c = b.autoCost?.cost ?? b.cost;
          if (!c) return acc;
          return acc
            ? { inputPerMillion: Math.max(acc.inputPerMillion, c.inputPerMillion), outputPerMillion: Math.max(acc.outputPerMillion, c.outputPerMillion) }
            : c;
        }, undefined)
      : undefined;
    const price = autoBasis ? estimatePriceFor(autoBasis) : declaredPrice;
    const backends: CharBackend[] = parsedBackends.map((b) => ({
      ...b,
      // Effective routing: policy + declared + quarantines + the estimate's
      // ceiling. Only OpenRouter credentials route by it; deriving it for the
      // rest is harmless (buildModel ignores it off the openrouter branch).
      routing: deriveRouting({
        declared: b.providerPrefs,
        estimate: price,
        quarantined: routingInputs?.quarantined?.(id, b.model) ?? [],
      }),
    }));
    backends.sort((a, b) => a.priority - b.priority);
    const sampling = o.defaultSampling ? asObject(o.defaultSampling, `catalog "${id}".defaultSampling`) : null;
    return {
      id,
      name: asString(o.name, `catalog "${id}".name`),
      version: typeof o.version === "string" && o.version.trim() ? o.version.trim() : undefined,
      description: typeof o.description === "string" ? o.description : "",
      enabled: o.enabled !== false, // default true
      showToUsers: o.showToUsers !== false, // default true
      price,
      declaredPrice: autoBasis ? declaredPrice : undefined,
      // TRUSTED window: resolveContextWindow() (context-budget.ts) ranks this
      // declared value ABOVE every other signal, so the whole §11.3
      // budget/clamp/overflow chain composes to exactly this number. A value above
      // a backend's real context_length makes us build a prompt the provider will
      // reject (502 + a wasted wallet hold) — the §11.18 failure. `npm run
      // check:catalog` cross-checks it against every backend's real limit at deploy
      // (min across backends, since a failover turn must fit the smallest). Anyone
      // relaxing the `> 0` guard here must keep that deploy check in force.
      contextWindow:
        Number.isFinite(Number(o.contextWindow)) && Number(o.contextWindow) > 0
          ? Number(o.contextWindow)
          : undefined,
      reasoningReserveMultiplier:
        Number.isFinite(Number(o.reasoningReserveMultiplier)) && Number(o.reasoningReserveMultiplier) >= 1
          ? Math.min(MAX_REASONING_MULTIPLIER, Number(o.reasoningReserveMultiplier)) // cap so a typo can't lock huge holds
          : undefined,
      structuredOutput: o.structuredOutput === true,
      // Content class — an ENUM like tokenizer, so unknown values fail LOUD;
      // absent defaults to "adult" (fail-safe for an 18+ product: the provider-
      // policy deploy check applies unless the operator explicitly opts out).
      content:
        o.content === undefined || o.content === null
          ? "adult"
          : o.content === "adult" || o.content === "clean"
            ? o.content
            : fail(`catalog "${id}".content "${String(o.content)}" must be "adult" or "clean"`),
      // Lenient boolean like structuredOutput (absent = false).
      vision: o.vision === true,
      // Item 13 SITE A — lenient boolean like structuredOutput (absent = false, so
      // no existing catalog breaks); the boot gate reads it.
      reasoning: o.reasoning === true,
      reasoningInChat: o.reasoningInChat === false ? false : undefined,
      // Item 13 SITE B — an ENUM, so validate STRICTLY: an unknown tokenizer id
      // fails LOUD on load (a silent bad value would mis-count every managed turn).
      tokenizer:
        o.tokenizer === undefined || o.tokenizer === null
          ? undefined
          : TOKENIZER_IDS.includes(o.tokenizer as TokenizerId)
            ? (o.tokenizer as TokenizerId)
            : fail(
                `catalog "${id}".tokenizer "${String(o.tokenizer)}" is not a known tokenizer (${TOKENIZER_IDS.join(", ")})`
              ),
      defaultSampling: sampling
        ? {
            temperature: Number.isFinite(Number(sampling.temperature))
              ? Number(sampling.temperature)
              : undefined,
            topP: Number.isFinite(Number(sampling.topP)) ? Number(sampling.topP) : undefined,
          }
        : undefined,
      backends,
    };
  });

  const defaultModelId =
    typeof root.defaultModelId === "string" ? root.defaultModelId : undefined;
  if (defaultModelId && !catalog.some((m) => m.id === defaultModelId && m.enabled))
    fail(`defaultModelId "${defaultModelId}" does not match an enabled catalog model`);

  // Concern 3 / audit S1 — the dedicated internal model pins (extraction, summary).
  // Each must reference an enabled entry (neither need be showToUsers; both are
  // internal). A typo fails LOUD on load rather than silently falling back to the
  // (pricier) turn model. One loop so a third pin can't be added half-validated.
  const pin = (key: "extractionModelId" | "summaryModelId"): string | undefined => {
    const id = typeof root[key] === "string" ? root[key] : undefined;
    if (id && !catalog.some((m) => m.id === id && m.enabled))
      fail(`${key} "${id}" does not match an enabled catalog model`);
    return id;
  };

  return {
    credentials,
    defaultModelId,
    extractionModelId: pin("extractionModelId"),
    summaryModelId: pin("summaryModelId"),
    catalog,
  };
}

// --- loader (Postgres source of truth, TTL-aware, YAML seed-fallback) --------

// Item #17. Postgres is the SOURCE OF TRUTH (singleton char_catalog doc); the
// YAML file is SEED-ONLY + a runtime fallback. Precedence on each (TTL-gated)
// load:
//   DB doc present  → decrypt creds + validate + serve (authoritative)
//   DB doc absent    → fall back to the YAML file (pre-seed / BYOK-only deploy)
//   DB unreachable   → fall back to the YAML file (logged; the wallet path needs
//                      the DB anyway, so a turn can't silently misbill while it's
//                      down — better than turning managed inference off)
// A PRESENT-but-malformed config in EITHER source throws LOUD and is NOT cached.
//
// Cross-replica convergence: an admin edit bumps the doc's updated_at; every
// process re-probes (a cheap `SELECT updated_at`) at most once per RELOAD_TTL_MS
// and reloads on change — same shape the old mtime cache had, keyed on the DB row
// instead of a local file, so replicas on separate disks now converge.
//
// CHAR_CATALOG_SOURCE=file forces file-only (skips the DB probe) — used by the
// pure no-DB catalog unit tests and as an ops escape hatch.
const RELOAD_TTL_MS = numEnv(process.env.CHAR_MODELS_RELOAD_TTL_MS, 5000);
const CATALOG_TABLE = "char_catalog";
const CATALOG_KEY = "global";
const FILE_ONLY = process.env.CHAR_CATALOG_SOURCE === "file";

type CatalogSource = "db" | "file";
interface CatalogCache {
  config: CharConfig | null;
  source: CatalogSource;
  /** Freshness token: `<doc updated_at | file mtime>:<active-quarantine hash>`.
   *  The quarantine half moves on insert, release AND expiry, so a quarantine
   *  that lapsed is dropped from routing within RELOAD_TTL_MS like any other
   *  change (host-quarantine.ts quarantineVersion). */
  token: string;
}
let cache: CatalogCache | null = null;
let lastCheckAt = 0;
let inflight: Promise<CharConfig | null> | null = null;

// --- stored-doc ↔ raw-config conversion (credentials encrypted at rest) ------

/** Persisted doc → the plaintext raw object `validateConfig` consumes (decrypts
 *  the credentials block). */
function fromStoredDoc(stored: StoredCatalogDoc): Record<string, unknown> {
  const credentials = stored.credentials_enc
    ? (JSON.parse(decryptString(stored.credentials_enc)) as Record<string, unknown>)
    : {};
  const { credentials_enc: _enc, ...rest } = stored;
  void _enc;
  return { ...rest, credentials };
}

/** Plaintext raw object → the persisted doc (encrypts the credentials block).
 *  Everything except `credentials` (catalog, defaults, extractionModelId, …)
 *  stays plaintext. */
function toStoredDoc(raw: Record<string, unknown>): StoredCatalogDoc {
  const { credentials, ...rest } = raw;
  return {
    ...(rest as Omit<StoredCatalogDoc, "credentials_enc">),
    credentials_enc: encryptString(JSON.stringify(credentials ?? {})),
  };
}

// --- DB source (lazy db import so this module stays importable without a DB) --

/** Cheap freshness probe: the doc's updated_at, or null when absent/unreachable.
 *  A missing table (unmigrated / pure unit test) or a DB error degrades to the
 *  YAML fallback; a non-missing-table error is logged for observability. */
async function probeDbVersion(): Promise<number | null> {
  try {
    const { readDocVersion } = await import("@/lib/db/doc-store");
    return await readDocVersion(CATALOG_TABLE, CATALOG_KEY);
  } catch (err) {
    if ((err as { code?: string }).code !== "42P01") {
      console.warn("[char-catalog] DB probe failed; falling back to YAML seed:", err);
    }
    return null;
  }
}

/** Read + decrypt + validate the persisted doc. A present-but-malformed doc
 *  throws LOUD (same discipline as a malformed YAML). */
async function readDbConfig(routing?: RoutingInputs): Promise<CharConfig> {
  const { readDoc } = await import("@/lib/db/doc-store");
  const stored = await readDoc<StoredCatalogDoc>(CATALOG_TABLE, CATALOG_KEY);
  if (!stored) throw new Error("char_catalog doc vanished between probe and read");
  return validateConfig(fromStoredDoc(stored), routing);
}

// --- automation inputs (quarantines + auto costs; own tables, own try/catch) ---

/** The automation version (active-quarantine hash + latest auto-cost write),
 *  or "" when unreadable (pre-migration, DB down, file-only mode). A failure
 *  here must never take the catalog down — routing simply runs without the
 *  automation, and says so once. */
async function automationVersionSafe(): Promise<string> {
  if (FILE_ONLY) return "";
  try {
    const { automationVersion } = await import("@/lib/inference/routing-automation");
    return await automationVersion();
  } catch (err) {
    if ((err as { code?: string }).code !== "42P01") console.warn("[char-catalog] automation probe failed; routing without quarantines/auto costs:", err);
    return "";
  }
}

/** The quarantine + auto-cost lookups for the derivation; empty on any failure. */
async function automationInputsSafe(): Promise<RoutingInputs> {
  if (FILE_ONLY) return {};
  try {
    const { automationInputs } = await import("@/lib/inference/routing-automation");
    return await automationInputs();
  } catch (err) {
    if ((err as { code?: string }).code !== "42P01") console.warn("[char-catalog] automation read failed; routing without quarantines/auto costs:", err);
    return {};
  }
}

// --- file source (seed + fallback) -------------------------------------------

async function statMtime(): Promise<number | null> {
  try {
    return (await fs.stat(CONFIG_PATH)).mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function readAndValidate(routing?: RoutingInputs): Promise<CharConfig | null> {
  const raw = await readRawFromFile();
  return raw ? validateConfig(raw, routing) : null;
}

/** Parse the YAML seed file into the raw config object, or null if absent. */
async function readRawFromFile(): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    text = await fs.readFile(CONFIG_PATH, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const root = yaml.load(text, { filename: CONFIG_PATH });
  if (!root || typeof root !== "object" || Array.isArray(root))
    throw new Error("Config root is not a mapping.");
  return root as Record<string, unknown>;
}

// Item 13 SITE A — the reasoning-model name REGEX has moved OUT of this module.
// It used to live here AND in scripts/check-catalog.mjs (two unsynchronized
// sources of truth), and the copy here was the BOOT backstop — so a typo in it
// could refuse server startup. The boot gate now keys off the EXPLICIT per-model
// `reasoning` flag (below), and the regex survives in ONE place only:
// scripts/check-catalog.mjs, where it is the DEPLOY-time advisory/fallback behind
// the authoritative OpenRouter `supported_parameters` check. See that script and
// docs/architecture/billing-reserve-and-reasoning.md §4.

/**
 * Catalog models EXPLICITLY flagged `reasoning: true` but missing a
 * `reasoningReserveMultiplier > 1` to cover the reasoning tokens billed as
 * completion. These under-reserve the pre-flight HOLD every turn (the settle is
 * still exact — see docs/architecture/billing-reserve-and-reasoning.md). The boot gate refuses
 * to start when this is non-empty. It keys off the operator's `reasoning` flag,
 * NOT a name-sniffing regex, so a renamed model is covered iff flagged and a regex
 * typo can never block boot; `npm run check:catalog` (authoritative OpenRouter
 * API) is the pre-deploy detector that also warns when a backend LOOKS like a
 * reasoning model but the flag is unset.
 */
export function findUnreservedReasoningModels(
  config: CharConfig
): { model: string; backend: string }[] {
  const out: { model: string; backend: string }[] = [];
  for (const m of config.catalog) {
    if (!m.reasoning) continue; // not flagged → boot gate doesn't police it
    const mult = Number(m.reasoningReserveMultiplier);
    if (Number.isFinite(mult) && mult > 1) continue; // covered
    out.push({ model: m.id, backend: m.backends[0]?.model ?? m.id });
  }
  return out;
}

/**
 * The tokenizer a MANAGED turn should count with (Item 13 SITE B): the explicit
 * catalog `tokenizer` field first, else name-sniff the PRIMARY backend's real
 * model id (never the branded id, which no sniffer recognises), else null → the
 * caller's char/4 heuristic. Returned as a resolved id so the whole turn (route
 * budget, composer, billing reserve) can key off one value.
 */
export function catalogTokenizerId(m: CharModel): TokenizerId | null {
  return m.tokenizer ?? resolveTokenizerId(m.backends[0]?.model ?? m.id);
}

/**
 * Wall-clock budget for ONE non-streaming call to this model.
 *
 * A REASONING model thinks before it emits its first token, so the same 384-token
 * answer that a plain model returns in seconds can take minutes — one flat
 * timeout across the catalog means "fast model wastes patience, reasoning model
 * is guaranteed to fail". (That is exactly how an interactive wand pinned to
 * `char-prime` dead-ended at 60 s.) The stretch is the operator's OWN
 * `reasoningReserveMultiplier` — already parsed and clamped to
 * MAX_REASONING_MULTIPLIER, already the number they tuned for how much extra a
 * reasoning model spends — so there is no second knob to drift from the first.
 *
 * `ceilingMs` is the caller's hard limit (its route/flow budget); the model never
 * gets to widen past it.
 */
export function providerTimeoutMsFor(m: CharModel, baseMs: number, ceilingMs: number): number {
  const stretched = m.reasoning ? baseMs * Math.max(1, m.reasoningReserveMultiplier ?? 1) : baseMs;
  return Math.round(Math.min(stretched, ceilingMs));
}

/**
 * The model as a CHAT turn sees it. With `reasoningInChat: false` the turn is
 * sent with reasoning disabled, so for the reply cap, the wallet hold and the
 * provider timeout it IS a non-reasoning model: no widening, no partition, no
 * ×multiplier hold. One derivation, consumed by every one of those, so the cap
 * we send and the money we reserve for it cannot disagree about whether the
 * model will think. Identity for every other model.
 */
export function forChatTurn<M extends Pick<CharModel, "reasoning" | "reasoningInChat" | "reasoningReserveMultiplier">>(m: M): M {
  return m.reasoning && m.reasoningInChat === false
    ? { ...m, reasoning: false, reasoningReserveMultiplier: 1 }
    : m;
}

/** True when a chat turn on this model must send `reasoning:{enabled:false}`. */
export function chatReasoningDisabled(m: Pick<CharModel, "reasoning" | "reasoningInChat"> | null): boolean {
  return Boolean(m && m.reasoning && m.reasoningInChat === false);
}

/**
 * Output-token cap for ONE call to this model WITH reasoning left on — the twin of
 * `providerTimeoutMsFor` (audit F4).
 *
 * A thinking model bills its chain of thought as COMPLETION tokens, against the same
 * `max_tokens` the answer has to fit in. Stretching only the wall clock (which is what
 * the task executor did) buys a reasoning pin more *time* to hit the identical
 * truncation: a long think = a JSON object that never closes = `invalid_output`. Same
 * knob as the timeout — the operator's declared `reasoningReserveMultiplier` — so the
 * headroom a run gets and the headroom the wallet holds for it can't drift apart.
 *
 * Pass the flat cap when reasoning is DISABLED for the call; the multiplier is exactly
 * the reasoning surcharge.
 */
export function reasoningOutputCap(m: CharModel, cap: number): number {
  return m.reasoning ? Math.ceil(cap * Math.max(1, m.reasoningReserveMultiplier ?? 1)) : cap;
}

export function loadCharConfig(): Promise<CharConfig | null> {
  if (inflight) return inflight;
  inflight = (async () => {
    const now = Date.now();
    // Warm + within the TTL → trust the cache, skip the probe entirely.
    if (cache && now - lastCheckAt < RELOAD_TTL_MS) return cache.config;
    lastCheckAt = now;

    // Source of truth: the DB doc when present (and not forced file-only). The
    // probe is a tiny SELECT updated_at (+ the automation version: active-
    // quarantine hash + latest auto-cost write); only re-read + re-validate on
    // change. Both are inputs to BOTH sources (2026-09-06): a replica on the
    // YAML fallback still routes and prices by them.
    const qv = await automationVersionSafe();
    if (!FILE_ONLY) {
      const dbVersion = await probeDbVersion();
      if (dbVersion !== null) {
        const token = `${dbVersion}:${qv}`;
        if (cache && cache.source === "db" && cache.token === token) return cache.config;
        // A malformed doc throws here; cache untouched → recovers after a fix.
        const config = await readDbConfig(await automationInputsSafe());
        cache = { config, source: "db", token };
        return config;
      }
    }

    // Fallback: the YAML seed file (pre-seed / unmigrated / DB down / forced).
    const mtimeMs = await statMtime();
    const token = `${mtimeMs ?? "absent"}:${qv}`;
    if (cache && cache.source === "file" && cache.token === token) return cache.config;
    const config = await readAndValidate(await automationInputsSafe());
    cache = { config, source: "file", token };
    return config;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Force an immediate re-read on the next load — used by the Reload button and
 * by every admin edit after it writes the doc. Clears the local cache so the next
 * load re-probes the DB (picking up another replica's edit immediately). */
export function reloadCharConfig(): Promise<CharConfig | null> {
  cache = null;
  lastCheckAt = 0;
  inflight = null;
  return loadCharConfig();
}

// --- accessors --------------------------------------------------------------

/** True when the catalog loads AND has ≥1 enabled+shown model (the managed gate). */
export async function isCharCatalogEnabled(): Promise<boolean> {
  try {
    const cfg = await loadCharConfig();
    return !!cfg && cfg.catalog.some((m) => m.enabled && m.showToUsers);
  } catch {
    return false;
  }
}

/** Resolve a branded model id to its full (server-side) entry — enabled only. */
export async function resolveCatalogModel(id: string): Promise<CharModel | null> {
  const cfg = await loadCharConfig();
  if (!cfg) return null;
  const m = cfg.catalog.find((x) => x.id === id);
  return m && m.enabled ? m : null;
}

/**
 * The dedicated cheap memory-extraction model (Concern 3), or null when the
 * catalog doesn't configure one (`extractionModelId` unset / not enabled) — in
 * which case the caller falls back to the turn model as the extractor. Resolved
 * fresh each call (cheap; loadCharConfig is memoized). Independent of
 * `showToUsers` — the extractor is internal, never a user-facing chat option.
 */
export async function resolveExtractionModel(): Promise<CharModel | null> {
  return resolvePin("extractionModelId");
}

/**
 * The dedicated rolling-summary model (audit S1), or null when the catalog
 * doesn't configure one (`summaryModelId` unset / not enabled) — in which case
 * the summariser runs on the chat's turn model, exactly as before. Ships UNSET,
 * so this is a no-op until an admin pins something.
 */
export async function resolveSummaryModel(): Promise<CharModel | null> {
  return resolvePin("summaryModelId");
}

/** Shared body of the two internal-pin resolvers above — one lookup, so they
 *  cannot drift on `enabled`/`showToUsers` handling. */
async function resolvePin(key: "extractionModelId" | "summaryModelId"): Promise<CharModel | null> {
  const cfg = await loadCharConfig();
  const id = cfg?.[key];
  if (!cfg || !id) return null;
  const m = cfg.catalog.find((x) => x.id === id);
  return m && m.enabled ? m : null;
}

/** A credential by name (server-side only). Throws if absent. */
export function getCredentialFrom(cfg: CharConfig, name: string): CharCredential {
  const cred = cfg.credentials[name];
  if (!cred) throw new Error(`Unknown Char credential: ${name}`);
  return cred;
}

/** The catalog id new/migrated users default to: explicit, else first enabled+shown. */
export async function defaultCatalogModelId(): Promise<string | null> {
  const cfg = await loadCharConfig();
  if (!cfg) return null;
  if (cfg.defaultModelId) return cfg.defaultModelId;
  return cfg.catalog.find((m) => m.enabled && m.showToUsers)?.id ?? null;
}

/** The default branded model's id + display NAME (e.g. "Char Prime") + its tuned
 *  defaultSampling, or null — used to label and seed a new user's connection. */
export async function defaultCatalogModel(): Promise<
  { id: string; name: string; defaultSampling?: { temperature?: number; topP?: number } } | null
> {
  const cfg = await loadCharConfig();
  if (!cfg) return null;
  const id = cfg.defaultModelId ?? cfg.catalog.find((m) => m.enabled && m.showToUsers)?.id;
  if (!id) return null;
  const m = cfg.catalog.find((x) => x.id === id && x.enabled);
  return m ? { id: m.id, name: m.name, defaultSampling: m.defaultSampling } : null;
}

// --- admin view (no keys) ---------------------------------------------------

interface AdminCredentialView {
  name: string;
  provider: string;
  /** Whether an API key is present (the key itself is NEVER returned). */
  hasKey: boolean;
  hasReverseProxy: boolean;
  /** The reverse-proxy URL (a routing URL, NOT a secret) — surfaced so the admin
   *  editor can pre-fill it for non-destructive edits. Absent when unset. */
  reverseProxy?: string;
  /** Whether a proxy password is present (the password itself is NEVER returned —
   *  it's a write-only secret like the API key). */
  hasProxyPassword: boolean;
}
interface AdminBackendView {
  credential: string;
  model: string;
  priority: number;
  /** False when this backend references a credential that doesn't exist. */
  credentialResolved: boolean;
  /** Operator-declared real COGS for this backend (Item 11), if set. */
  cost?: CatalogPrice;
  /** The operator's DECLARED host prefs, exactly as written (what an edit
   *  round-trips). */
  providerPrefs?: OpenRouterProviderPrefs;
  /** The EFFECTIVE routing a call sends (policy + declared + quarantines +
   *  ceiling) — read-only, derived; shown so an admin sees what will happen. */
  routing?: OpenRouterRouting;
  /** The market-tracking cost the nightly refresh applied, if any. */
  autoCost?: AppliedAutoCost;
}
interface AdminModelView {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  showToUsers: boolean;
  inputPerMillion: number;
  outputPerMillion: number;
  /** The YAML price when the estimate above was auto-priced from the market. */
  declaredPrice?: CatalogPrice;
  contextWindow?: number;
  /** Whether this model forces structured output for memory extraction (Concern 1). */
  structuredOutput: boolean;
  /** Operator-declared reasoning model (Item 13) — the boot gate keys off this. */
  reasoning: boolean;
  /** Reasoning completion-reserve multiplier, if set (pairs with `reasoning`). */
  reasoningReserveMultiplier?: number;
  /** Explicit tokenizer id (Item 13), if set; else undefined (name-sniffed). */
  tokenizer?: TokenizerId;
  /** Default sampling, if the model tunes it (surfaced for the admin editor). */
  temperature?: number;
  topP?: number;
  backends: AdminBackendView[];
}
export interface AdminCatalogView {
  /** True when the file loaded and validated. */
  ok: boolean;
  /** Whether a config file exists at all (false = feature simply off). */
  present: boolean;
  /** Validation/parse error message when ok is false. */
  error?: string;
  defaultModelId?: string;
  /** The dedicated memory-extraction model id (Concern 3), if configured. */
  extractionModelId?: string;
  /** The dedicated rolling-summary model id (audit S1), if configured. */
  summaryModelId?: string;
  credentials: AdminCredentialView[];
  catalog: AdminModelView[];
}

/**
 * Everything the admin UI needs to inspect the catalog — branded models,
 * prices, and backend priorities by credential NAME, plus a validation/health
 * verdict — with API keys stripped. On a load/validate error returns
 * `{ ok: false, error }` instead of throwing, so the page can render the problem.
 */
export async function getAdminCatalogView(): Promise<AdminCatalogView> {
  let cfg: CharConfig | null;
  try {
    cfg = await loadCharConfig();
  } catch (err) {
    return {
      ok: false,
      present: true,
      error: err instanceof Error ? err.message : String(err),
      credentials: [],
      catalog: [],
    };
  }
  if (!cfg) {
    return { ok: false, present: false, credentials: [], catalog: [] };
  }
  const loaded = cfg; // non-null after the guard; captured so the nested map closure below narrows without `!`
  return {
    ok: true,
    present: true,
    defaultModelId: cfg.defaultModelId,
    extractionModelId: cfg.extractionModelId,
    summaryModelId: cfg.summaryModelId,
    credentials: Object.values(cfg.credentials).map((c) => ({
      name: c.name,
      provider: c.provider,
      hasKey: Boolean(c.apiKey),
      hasReverseProxy: Boolean(c.reverseProxy?.trim()),
      // The reverse-proxy URL is a routing URL, not a secret — surfaced so the
      // editor can pre-fill it. apiKey + proxyPassword are secrets and stay stripped.
      reverseProxy: c.reverseProxy?.trim() ? c.reverseProxy : undefined,
      hasProxyPassword: Boolean(c.proxyPassword),
    })),
    catalog: cfg.catalog.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      enabled: m.enabled,
      showToUsers: m.showToUsers,
      inputPerMillion: m.price.inputPerMillion,
      outputPerMillion: m.price.outputPerMillion,
      declaredPrice: m.declaredPrice,
      contextWindow: m.contextWindow,
      structuredOutput: Boolean(m.structuredOutput),
      reasoning: Boolean(m.reasoning),
      reasoningReserveMultiplier: m.reasoningReserveMultiplier,
      tokenizer: m.tokenizer,
      temperature: m.defaultSampling?.temperature,
      topP: m.defaultSampling?.topP,
      backends: m.backends.map((b) => ({
        credential: b.credential,
        model: b.model,
        priority: b.priority,
        credentialResolved: Boolean(loaded.credentials[b.credential]),
        cost: b.cost,
        providerPrefs: b.providerPrefs,
        routing: b.routing,
        autoCost: b.autoCost,
      })),
    })),
  };
}

/** Browser-safe projection: enabled + shown models, prices, no backends/keys. */
export async function getPublicCatalog(): Promise<PublicCharModel[]> {
  const cfg = await loadCharConfig();
  if (!cfg) return [];
  return cfg.catalog
    .filter((m) => m.enabled && m.showToUsers)
    .map((m) => ({
      id: m.id,
      name: m.name,
      version: m.version,
      description: m.description,
      inputPerMillion: m.price.inputPerMillion,
      outputPerMillion: m.price.outputPerMillion,
      contextWindow: m.contextWindow,
    }));
}

/**
 * Advisory backend context ceilings for the admin editor (§11.18): per branded
 * model, the MINIMUM real `context_length` across its backends that a public
 * provider catalog (OpenRouter) knows — the effective window a failover turn must
 * fit. Omitted for a model whose backends are all private/self-hosted/unknown.
 * Best-effort + cached (`getModelCapabilities`, 15-min shared fetch); never throws
 * — a lookup miss simply drops that backend from the min. The DEPLOY-TIME
 * enforcement is `npm run check:catalog` (fails the build on an overflow); this
 * powers only the non-blocking warning next to the contextWindow field. Kept out
 * of `getAdminCatalogView` so that pure/DB-only path stays network-free; the admin
 * page calls both and passes this map alongside the view.
 */
export async function getCatalogBackendLimits(): Promise<Record<string, number>> {
  const cfg = await loadCharConfig();
  if (!cfg) return {};
  const loaded = cfg; // narrow for the closures below without `!`
  // Dynamic import (like doc-store elsewhere in this file) keeps next/cache out of
  // the module graph for the file-source catalog tests, which never call this.
  const { getModelCapabilities } = await import("@/lib/connection/model-capabilities");
  const out: Record<string, number> = {};
  await Promise.all(
    loaded.catalog.map(async (m) => {
      let min: number | null = null;
      for (const b of m.backends) {
        const provider = loaded.credentials[b.credential]?.provider;
        if (!provider) continue;
        const caps = await getModelCapabilities(provider, b.model);
        if (caps && (min === null || caps.contextWindow < min)) min = caps.contextWindow;
      }
      if (min !== null) out[m.id] = min;
    })
  );
  return out;
}

// --- seeding (YAML → Postgres) ----------------------------------------------

/**
 * Idempotent boot seed (item #17): if the char_catalog doc is ABSENT, import the
 * YAML seed file into Postgres (encrypting the credentials block). Validates
 * first so a malformed seed surfaces LOUD. Absent-only + advisory-locked, so
 * concurrent boots seed exactly once and an existing doc (admin edits) is NEVER
 * clobbered. No file → nothing to seed (BYOK-only deploy). After the seed the DB
 * is authoritative and hand-edits to the YAML are ignored — re-import with
 * `reimportCatalogFromFile()` / `npm run catalog:seed --force`.
 */
export async function seedCatalogIfAbsent(): Promise<{ seeded: boolean; reason: string }> {
  const { readDoc, mutateDoc } = await import("@/lib/db/doc-store");
  if (await readDoc<StoredCatalogDoc>(CATALOG_TABLE, CATALOG_KEY))
    return { seeded: false, reason: "already-present" };
  const raw = await readRawFromFile();
  if (!raw) return { seeded: false, reason: "no-seed-file" };
  validateConfig(raw); // fail LOUD on a malformed seed before it lands
  const doc = toStoredDoc(raw);
  // Absent-only inside the advisory lock: a racing boot that already seeded wins;
  // we don't overwrite it (returns the existing doc unchanged).
  await mutateDoc<StoredCatalogDoc>(CATALOG_TABLE, CATALOG_KEY, (cur) => cur ?? doc);
  await reloadCharConfig();
  return { seeded: true, reason: "seeded-from-file" };
}

/** Force-import the YAML seed file, OVERWRITING the DB doc (operator action:
 *  `npm run catalog:seed --force`). Validates first (fail LOUD). */
export async function reimportCatalogFromFile(): Promise<{ imported: boolean; reason: string }> {
  const raw = await readRawFromFile();
  if (!raw) return { imported: false, reason: "no-seed-file" };
  validateConfig(raw);
  const { writeDoc } = await import("@/lib/db/doc-store");
  await writeDoc<StoredCatalogDoc>(CATALOG_TABLE, CATALOG_KEY, toStoredDoc(raw));
  await reloadCharConfig();
  return { imported: true, reason: "imported-from-file" };
}

// --- admin mutations (Postgres write-back + hot reload) ---------------------

// Apply a structural edit to the catalog and persist it to Postgres. mutateDoc
// takes a transaction-scoped advisory lock (cross-process, unlike the old file
// write), reads the current doc, we DECRYPT the credentials, mutate the plain
// object, RE-VALIDATE (so a bad edit can never land — the tx rolls back on
// throw), then RE-ENCRYPT + persist. updated_at bumps → every other replica
// re-probes and converges within RELOAD_TTL_MS. reloadCharConfig() refreshes
// this process immediately.
async function mutateCatalog(
  mutate: (root: Record<string, unknown>) => void
): Promise<AdminCatalogView> {
  const { mutateDoc } = await import("@/lib/db/doc-store");
  await mutateDoc<StoredCatalogDoc>(CATALOG_TABLE, CATALOG_KEY, (current) => {
    if (!current)
      throw new Error(
        "No managed catalog to edit. Seed it from data/char-models.yaml first (npm run catalog:seed)."
      );
    const obj = fromStoredDoc(current);
    mutate(obj);
    validateConfig(obj); // throws LOUD if the edit produced something invalid
    // Margin guard on the ADMIN write path (the deploy-time check:catalog only
    // sees the YAML seed — an admin edit lands straight in the DB and would
    // bypass it). Deterministic (declared costs only); the daily margin sweep
    // covers live upstream pricing. Deliberately NOT in validateConfig: an
    // existing doc must keep loading — only a NEW edit that creates a loss is
    // rejected.
    assertPriceCoversDeclaredCosts(obj);
    return toStoredDoc(obj);
  });
  await reloadCharConfig();
  return getAdminCatalogView();
}

function catalogArray(root: Record<string, unknown>): Array<Record<string, unknown>> {
  if (!Array.isArray(root.catalog)) throw new Error("catalog is not a list");
  return root.catalog as Array<Record<string, unknown>>;
}

/** Reject a catalog whose branded price sits BELOW a backend's operator-declared
 * cost on either leg — every turn that backend serves would lose money (audit
 * F2's admin-edit hole). Only declared `backends[].cost` is compared (offline,
 * deterministic — a save path must not depend on the network); the margin sweep
 * (margin-watch.ts) covers live upstream pricing daily. Exported for the
 * billing-catalog test suite (pure — no DB). */
export function assertPriceCoversDeclaredCosts(root: Record<string, unknown>): void {
  for (const m of catalogArray(root)) {
    const price = m.price as { inputPerMillion?: unknown; outputPerMillion?: unknown } | undefined;
    const priceIn = Number(price?.inputPerMillion);
    const priceOut = Number(price?.outputPerMillion);
    if (!Number.isFinite(priceIn) || !Number.isFinite(priceOut)) continue; // validateConfig owns shape
    const backends = Array.isArray(m.backends) ? (m.backends as Array<Record<string, unknown>>) : [];
    for (const b of backends) {
      const cost = b.cost as { inputPerMillion?: unknown; outputPerMillion?: unknown } | undefined;
      const costIn = Number(cost?.inputPerMillion);
      const costOut = Number(cost?.outputPerMillion);
      if (!Number.isFinite(costIn) || !Number.isFinite(costOut)) continue;
      if (priceIn < costIn || priceOut < costOut) {
        throw new Error(
          `Model "${String(m.id)}" price ($${priceIn}/M in, $${priceOut}/M out) is below backend "${String(
            b.model
          )}" declared cost ($${costIn}/M in, $${costOut}/M out) — every turn it serves would lose money. Raise the price or fix the cost.`
        );
      }
    }
  }
}
function findModel(root: Record<string, unknown>, id: string): Record<string, unknown> {
  const m = catalogArray(root).find((x) => x.id === id);
  if (!m) throw new Error(`No model "${id}".`);
  return m;
}

/** Set the branded model new/migrated users default to (must be enabled). */
export function adminSetDefaultModel(id: string): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    findModel(root, id);
    root.defaultModelId = id;
  });
}

/** Set (or clear) the dedicated memory-extraction model (Concern 3). `null`
 * removes the pointer so extraction reuses the turn model — we delete the key
 * (rather than persist an empty string) to keep the doc/YAML clean, matching
 * the delete-on-off convention. A non-null id must reference an ENABLED catalog
 * model; `validateConfig` inside `mutateCatalog` is the loud gate and rolls back
 * a bad value. Note: this is intentionally independent of `showToUsers` — the
 * extractor is internal and typically hidden. */
export function adminSetExtractionModel(id: string | null): Promise<AdminCatalogView> {
  return adminSetPin("extractionModelId", id);
}

/** Set (or clear) the dedicated rolling-summary model (audit S1). Same contract
 * as {@link adminSetExtractionModel}: `null` clears the pointer so the summary
 * reuses the chat's turn model (the shipped default). */
export function adminSetSummaryModel(id: string | null): Promise<AdminCatalogView> {
  return adminSetPin("summaryModelId", id);
}

function adminSetPin(
  key: "extractionModelId" | "summaryModelId",
  id: string | null
): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    if (id === null) delete root[key];
    else {
      findModel(root, id);
      root[key] = id;
    }
  });
}

/** Enable/disable a model. Disabling the current default repoints it to the
 * first remaining enabled model (or clears it) so the file stays valid.
 * Disabling the model currently pinned as `extractionModelId`/`summaryModelId`
 * is intentionally NOT auto-cleared here — `validateConfig` rejects the disable
 * so the operator gets a loud error instead of a silent (pricier) fallback to
 * the turn model. */
export function adminSetModelEnabled(id: string, enabled: boolean): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const m = findModel(root, id);
    m.enabled = enabled;
    if (!enabled && root.defaultModelId === id) {
      const next = catalogArray(root).find((x) => x.id !== id && x.enabled !== false);
      if (next) root.defaultModelId = next.id;
      else delete root.defaultModelId;
    }
  });
}

/** Toggle a model's `structuredOutput` flag — whether memory extraction forces
 * provider structured output (Concern 1) for this model. We delete the key when
 * turning it OFF (default is off) so the YAML stays clean rather than carrying a
 * `structuredOutput: false` line. The flag's capability is NOT verified here —
 * only `npm run check:catalog` (the pre-deploy guard) can authoritatively confirm
 * an OpenRouter backend actually supports structured output; a mis-flag
 * hard-errors extraction every turn. The admin UI links to that guard. */
export function adminSetStructuredOutput(id: string, structuredOutput: boolean): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const m = findModel(root, id);
    if (structuredOutput) m.structuredOutput = true;
    else delete m.structuredOutput;
  });
}

/** Move a model up/down in the catalog (its display order and the
 * "first enabled" default fallback). Edge moves are a no-op. */
export function adminMoveModel(id: string, dir: "up" | "down"): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const arr = catalogArray(root);
    const i = arr.findIndex((x) => x.id === id);
    if (i < 0) throw new Error(`No model "${id}".`);
    const j = dir === "up" ? i - 1 : i + 1;
    if (j < 0 || j >= arr.length) return;
    // both indices are in range (i from findIndex, j bounds-checked above)
    const a = arr[i];
    const b = arr[j];
    if (a === undefined || b === undefined) return;
    arr[i] = b;
    arr[j] = a;
  });
}

/** Move a backend up/down within a model's failover list and renumber
 * priorities to match the new order (1 = tried first). Edge moves are a no-op. */
export function adminMoveBackend(
  modelId: string,
  fromIndex: number,
  dir: "up" | "down"
): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const m = findModel(root, modelId);
    if (!Array.isArray(m.backends)) throw new Error("backends is not a list");
    const arr = m.backends as Array<Record<string, unknown>>;
    const i = fromIndex;
    const j = dir === "up" ? i - 1 : i + 1;
    if (i < 0 || i >= arr.length || j < 0 || j >= arr.length) return;
    // both indices bounds-checked above
    const a = arr[i];
    const b = arr[j];
    if (a === undefined || b === undefined) return;
    arr[i] = b;
    arr[j] = a;
    arr.forEach((bk, idx) => (bk.priority = idx + 1));
  });
}

// --- Phase 2: full field + model + backend editing --------------------------
// Every mutation below runs through mutateCatalog → mutateDoc (advisory-locked,
// cross-process) → validateConfig (fails LOUD; the tx rolls back so a bad edit
// never lands). A `null` field means "clear it" (the key is deleted so the doc
// stays clean, mirroring adminSetStructuredOutput's delete-on-off).

/** Scalar per-model fields the admin UI can patch. `undefined` = leave as-is;
 *  `null` (where allowed) = clear. Price/sampling are flattened for the wire. */
export interface ModelFieldsPatch {
  name?: string;
  description?: string;
  inputPerMillion?: number;
  outputPerMillion?: number;
  contextWindow?: number | null;
  reasoning?: boolean;
  reasoningReserveMultiplier?: number | null;
  tokenizer?: TokenizerId | null;
  showToUsers?: boolean;
  structuredOutput?: boolean;
  temperature?: number | null;
  topP?: number | null;
}

/** Patch a model's editable fields (name, price, context, reasoning, tokenizer,
 *  visibility, structured-output, default sampling). Unknown model → throws. */
export function adminSetModelFields(id: string, fields: ModelFieldsPatch): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const m = findModel(root, id);
    if (fields.name !== undefined) m.name = fields.name;
    if (fields.description !== undefined) {
      if (fields.description) m.description = fields.description;
      else delete m.description;
    }
    if (fields.inputPerMillion !== undefined || fields.outputPerMillion !== undefined) {
      const price =
        m.price && typeof m.price === "object" ? (m.price as Record<string, unknown>) : {};
      if (fields.inputPerMillion !== undefined) price.inputPerMillion = fields.inputPerMillion;
      if (fields.outputPerMillion !== undefined) price.outputPerMillion = fields.outputPerMillion;
      m.price = price;
    }
    if (fields.contextWindow !== undefined) {
      if (fields.contextWindow === null) delete m.contextWindow;
      else m.contextWindow = fields.contextWindow;
    }
    if (fields.reasoning !== undefined) {
      if (fields.reasoning) m.reasoning = true;
      else delete m.reasoning;
    }
    if (fields.reasoningReserveMultiplier !== undefined) {
      if (fields.reasoningReserveMultiplier === null) delete m.reasoningReserveMultiplier;
      else m.reasoningReserveMultiplier = fields.reasoningReserveMultiplier;
    }
    if (fields.tokenizer !== undefined) {
      if (fields.tokenizer === null) delete m.tokenizer;
      else m.tokenizer = fields.tokenizer;
    }
    if (fields.showToUsers !== undefined) m.showToUsers = fields.showToUsers;
    if (fields.structuredOutput !== undefined) {
      if (fields.structuredOutput) m.structuredOutput = true;
      else delete m.structuredOutput;
    }
    if (fields.temperature !== undefined || fields.topP !== undefined) {
      const s =
        m.defaultSampling && typeof m.defaultSampling === "object"
          ? (m.defaultSampling as Record<string, unknown>)
          : {};
      if (fields.temperature !== undefined) {
        if (fields.temperature === null) delete s.temperature;
        else s.temperature = fields.temperature;
      }
      if (fields.topP !== undefined) {
        if (fields.topP === null) delete s.topP;
        else s.topP = fields.topP;
      }
      if (Object.keys(s).length) m.defaultSampling = s;
      else delete m.defaultSampling;
    }
  });
}

/** Create a new branded model — a minimal valid skeleton (one backend on an
 *  existing credential, zero price). The admin then edits fields + backends.
 *  Duplicate id / unknown credential → throws (validateConfig). */
export function adminAddModel(args: {
  id: string;
  name: string;
  credential: string;
  backendModel: string;
}): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const arr = catalogArray(root);
    if (arr.some((x) => x.id === args.id)) throw new Error(`Model "${args.id}" already exists.`);
    arr.push({
      id: args.id,
      name: args.name,
      description: "",
      price: { inputPerMillion: 0, outputPerMillion: 0 },
      backends: [{ credential: args.credential, model: args.backendModel, priority: 1 }],
    });
  });
}

/** Delete a model, repointing defaultModelId to the first remaining enabled model
 *  (or clearing it) and clearing the internal pins (extractionModelId /
 *  summaryModelId) if they referenced this one, so the config stays valid. */
export function adminDeleteModel(id: string): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const arr = catalogArray(root);
    const i = arr.findIndex((x) => x.id === id);
    if (i < 0) throw new Error(`No model "${id}".`);
    arr.splice(i, 1);
    if (root.defaultModelId === id) {
      const next = arr.find((x) => x.enabled !== false);
      if (next) root.defaultModelId = next.id;
      else delete root.defaultModelId;
    }
    if (root.extractionModelId === id) delete root.extractionModelId;
    if (root.summaryModelId === id) delete root.summaryModelId;
  });
}

/** Add (index = null) or replace (index ≥ 0) a backend on a model. Priorities are
 *  renumbered to array order afterwards (1 = tried first). `cost` is set only when
 *  BOTH costIn + costOut are given (the operator's real COGS), else cleared. */
export function adminUpsertBackend(
  modelId: string,
  index: number | null,
  backend: { credential: string; model: string; costIn?: number | null; costOut?: number | null }
): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const m = findModel(root, modelId);
    if (!Array.isArray(m.backends)) m.backends = [];
    const arr = m.backends as Array<Record<string, unknown>>;
    const entry: Record<string, unknown> = { credential: backend.credential, model: backend.model, priority: 1 };
    if (backend.costIn != null && backend.costOut != null)
      entry.cost = { inputPerMillion: backend.costIn, outputPerMillion: backend.costOut };
    if (index === null) arr.push(entry);
    else {
      if (index < 0 || index >= arr.length) throw new Error("backend index out of range");
      // The editor posts credential/model/cost only; the host prefs it never
      // showed must survive the save. Rebuilding the entry from scratch used to
      // drop them — an admin clicking "save" silently un-pinned every host
      // (2026-09-06 review).
      const existing = arr[index];
      if (existing?.providerPrefs !== undefined) entry.providerPrefs = existing.providerPrefs;
      arr[index] = entry;
    }
    arr.forEach((b, idx) => (b.priority = idx + 1));
  });
}

/** Remove a backend. A model must keep at least one (validateConfig enforces it
 *  too, but we throw a friendlier message first). Priorities renumber to order. */
export function adminDeleteBackend(modelId: string, index: number): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const m = findModel(root, modelId);
    if (!Array.isArray(m.backends)) throw new Error("backends is not a list");
    const arr = m.backends as Array<Record<string, unknown>>;
    if (index < 0 || index >= arr.length) throw new Error("backend index out of range");
    if (arr.length <= 1) throw new Error("A model must keep at least one backend.");
    arr.splice(index, 1);
    arr.forEach((b, idx) => (b.priority = idx + 1));
  });
}

// --- Phase 3: credential editing (write-only secrets) -----------------------
// Named provider API keys live in the ENCRYPTED credentials block. Inside
// mutateCatalog the block is already DECRYPTED (fromStoredDoc), so we can read the
// current plaintext key to RETAIN it, mutate the plain object, and re-encrypt on
// the way out (toStoredDoc). validateConfig (run inside the tx) rejects an unknown
// or keyless provider and a backend referencing a missing credential — a bad edit
// rolls back and never lands. The raw apiKey/proxyPassword NEVER leave the server.

function credentialsMap(root: Record<string, unknown>): Record<string, Record<string, unknown>> {
  if (!root.credentials || typeof root.credentials !== "object" || Array.isArray(root.credentials))
    root.credentials = {};
  return root.credentials as Record<string, Record<string, unknown>>;
}

/**
 * Add or edit a named catalog credential. WRITE-ONLY KEY: on an EXISTING credential
 * a blank/omitted `apiKey` RETAINS the current key (the box is never pre-filled in
 * the UI); a NEW credential REQUIRES a key. `reverseProxy` (a non-secret routing
 * URL) is set when non-blank and cleared when blank. `proxyPassword` is a write-only
 * secret meaningful only alongside a `reverseProxy`: set when non-blank, retained
 * when blank, dropped when there is no reverseProxy. Provider correctness (known +
 * has an API-key slot) is enforced by validateConfig → the tx rolls back on a bad one.
 */
export function adminUpsertCredential(input: {
  name: string;
  provider: string;
  apiKey?: string;
  reverseProxy?: string;
  proxyPassword?: string;
}): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const creds = credentialsMap(root);
    const existing = creds[input.name];

    // Key: retain the current one when the box is blank on an existing credential;
    // a brand-new credential must carry a key.
    let apiKey: string;
    const trimmedApiKey = input.apiKey?.trim();
    if (trimmedApiKey) {
      apiKey = trimmedApiKey;
    } else if (existing && typeof existing.apiKey === "string" && existing.apiKey) {
      apiKey = existing.apiKey; // write-only: keep the encrypted-at-rest key untouched
    } else {
      throw new Error(`A new credential requires an API key.`);
    }

    const entry: Record<string, unknown> = { name: input.name, provider: input.provider, apiKey };

    // reverseProxy: non-secret. Non-blank sets it; blank clears it (and its password).
    const reverseProxy = input.reverseProxy?.trim() ?? "";
    if (reverseProxy) {
      entry.reverseProxy = reverseProxy;
      // proxyPassword: write-only secret, only meaningful with a reverseProxy.
      const trimmedProxyPassword = input.proxyPassword?.trim();
      if (trimmedProxyPassword) entry.proxyPassword = trimmedProxyPassword;
      else if (existing && typeof existing.proxyPassword === "string" && existing.proxyPassword)
        entry.proxyPassword = existing.proxyPassword; // retain
    }

    creds[input.name] = entry;
  });
}

/**
 * Remove a named credential. A friendly pre-check rejects a credential still
 * referenced by any backend (validateConfig would also reject it, but with a less
 * actionable message). Unknown name → throws. The tx rolls back on either throw.
 */
export function adminDeleteCredential(name: string): Promise<AdminCatalogView> {
  return mutateCatalog((root) => {
    const creds = credentialsMap(root);
    if (!creds[name]) throw new Error(`No credential "${name}".`);
    const usedBy = catalogArray(root)
      .filter((m) =>
        Array.isArray(m.backends) &&
        (m.backends as Array<Record<string, unknown>>).some((b) => b.credential === name)
      )
      .map((m) => String(m.id));
    if (usedBy.length)
      throw new Error(
        `Credential "${name}" is used by model(s) ${usedBy.join(", ")} — remove or repoint those backends first.`
      );
    delete creds[name];
  });
}
