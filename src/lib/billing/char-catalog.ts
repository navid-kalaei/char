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
import { getProvider } from "../providers";
import { numEnv } from "../env-flags";
import type { CatalogPrice } from "../usage-pricing";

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
}

/** A branded model the user sees and selects. */
export interface CharModel {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Whether it appears in the user picker (still routable when false). */
  showToUsers: boolean;
  /** Admin-set ALL-IN price (USD per 1M tokens) — what the user pays. */
  price: CatalogPrice;
  contextWindow?: number;
  /** Completion-reserve multiplier for REASONING models that bill reasoning
   * tokens as completion beyond max_tokens (so the pre-flight reserve covers the
   * extra). 1 = no change (default). Only widens the HOLD; the settle is always
   * the exact branded charge for real tokens. */
  reasoningReserveMultiplier?: number;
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
  /** Backends sorted ascending by priority (primary first). */
  backends: CharBackend[];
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
  catalog: CharModel[];
}

/** The ONLY catalog shape that may reach the browser — no backends, no keys. */
export interface PublicModel {
  id: string;
  name: string;
  description: string;
  inputPerMillion: number;
  outputPerMillion: number;
  contextWindow?: number;
}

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
  return { inputPerMillion: input, outputPerMillion: output };
}

function validateConfig(parsed: unknown): CharConfig {
  const root = asObject(parsed, "config root");

  // Credentials.
  const credsRaw = asObject(root.credentials ?? {}, "credentials");
  const credentials: Record<string, CharCredential> = {};
  for (const [name, raw] of Object.entries(credsRaw)) {
    const o = asObject(raw, `credential "${name}"`);
    const provider = asString(o.provider, `credential "${name}".provider`);
    if (!getProvider(provider)) fail(`credential "${name}" references unknown provider "${provider}"`);
    if (!getProvider(provider)!.secretKey)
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
    const backends: CharBackend[] = (backendsRaw as unknown[]).map((b, j) => {
      const bo = asObject(b, `catalog "${id}".backends[${j}]`);
      const credential = asString(bo.credential, `catalog "${id}".backends[${j}].credential`);
      if (!credentials[credential])
        fail(`catalog "${id}".backends[${j}] references unknown credential "${credential}"`);
      const priority = Number(bo.priority);
      return {
        credential,
        model: asString(bo.model, `catalog "${id}".backends[${j}].model`),
        priority: Number.isFinite(priority) ? priority : j + 1,
        // Optional real COGS for this backend (Item 11). Validated with the same
        // ≥0 price shape; absent → base cost falls back (provider-reported → table).
        cost:
          bo.cost !== undefined && bo.cost !== null
            ? asPrice(bo.cost, `catalog "${id}".backends[${j}].cost`)
            : undefined,
      };
    });
    backends.sort((a, b) => a.priority - b.priority);
    const sampling = o.defaultSampling ? asObject(o.defaultSampling, `catalog "${id}".defaultSampling`) : null;
    return {
      id,
      name: asString(o.name, `catalog "${id}".name`),
      description: typeof o.description === "string" ? o.description : "",
      enabled: o.enabled !== false, // default true
      showToUsers: o.showToUsers !== false, // default true
      price: asPrice(o.price, `catalog "${id}".price`),
      contextWindow:
        Number.isFinite(Number(o.contextWindow)) && Number(o.contextWindow) > 0
          ? Number(o.contextWindow)
          : undefined,
      reasoningReserveMultiplier:
        Number.isFinite(Number(o.reasoningReserveMultiplier)) && Number(o.reasoningReserveMultiplier) >= 1
          ? Math.min(10, Number(o.reasoningReserveMultiplier)) // cap so a typo can't lock huge holds
          : undefined,
      structuredOutput: o.structuredOutput === true,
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

  // Concern 3 — the dedicated extraction model. Must reference an enabled entry
  // (it need not be showToUsers; extraction is internal). A typo fails LOUD on
  // load rather than silently falling back to the turn model.
  const extractionModelId =
    typeof root.extractionModelId === "string" ? root.extractionModelId : undefined;
  if (extractionModelId && !catalog.some((m) => m.id === extractionModelId && m.enabled))
    fail(`extractionModelId "${extractionModelId}" does not match an enabled catalog model`);

  return { credentials, defaultModelId, extractionModelId, catalog };
}

// --- loader (mtime-aware, auto-reloading) -----------------------------------

// The catalog is cached with the file's mtime. To pick up edits WITHOUT a
// restart, we re-stat the file at most once per RELOAD_TTL_MS: if the mtime
// changed (or the file appeared/disappeared) we re-read + re-validate, else we
// serve the cache. So a hand-edit OR a dashboard write goes live within a few
// seconds on every process — no button required (the Reload button and the
// admin edits still force an immediate refresh via reloadCharConfig).
// Concurrent callers share one in-flight load. A MISSING file caches as null
// (feature off); a PRESENT-but-malformed file throws LOUD and is NOT cached, so
// the next call after a fix recovers.
const RELOAD_TTL_MS = numEnv(process.env.CHAR_MODELS_RELOAD_TTL_MS, 5000);

interface CatalogCache {
  config: CharConfig | null;
  /** File mtime at read time; null when the file was absent. */
  mtimeMs: number | null;
}
let cache: CatalogCache | null = null;
let lastCheckAt = 0;
let inflight: Promise<CharConfig | null> | null = null;

async function statMtime(): Promise<number | null> {
  try {
    return (await fs.stat(CONFIG_PATH)).mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function readAndValidate(): Promise<CharConfig | null> {
  let raw: string;
  try {
    raw = await fs.readFile(CONFIG_PATH, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  return validateConfig(yaml.load(raw, { filename: CONFIG_PATH }));
}

// Tight, high-confidence reasoning-model name patterns — used by the BOOT gate
// (instrumentation.ts), which hard-blocks startup, so it must avoid false
// positives. Only definitive families. The pre-deploy `npm run check:catalog`
// uses the authoritative OpenRouter `supported_parameters` API (with a looser
// static fallback) and is the primary gate; this is the can't-forget backstop.
const REASONING_MODEL_PATTERNS = [
  /(^|\/)o[134]([-.]|$)/i, // OpenAI o1 / o3 / o4
  /deepseek-?r1/i,
  /deepseek.*reasoner/i,
  /\bqwq\b/i,
  /aion-2/i, // aion-labs aion-2.x
  /magistral/i, // Mistral reasoning
];

/** Heuristic: does this backend model id name a known reasoning model? */
export function isLikelyReasoningModel(modelId: string): boolean {
  return REASONING_MODEL_PATTERNS.some((re) => re.test(modelId));
}

/**
 * Catalog models with a (likely) REASONING backend but no
 * `reasoningReserveMultiplier > 1` to cover the reasoning tokens billed as
 * completion. These under-reserve every turn — see
 * docs/BILLING-RESERVE-AND-REASONING.md. The boot gate refuses to start when this
 * is non-empty; `npm run check:catalog` is the authoritative pre-deploy version.
 */
export function findUnreservedReasoningModels(
  config: CharConfig
): { model: string; backend: string }[] {
  const out: { model: string; backend: string }[] = [];
  for (const m of config.catalog) {
    const mult = Number(m.reasoningReserveMultiplier);
    if (Number.isFinite(mult) && mult > 1) continue; // covered
    const offending = m.backends.find((b) => isLikelyReasoningModel(b.model));
    if (offending) out.push({ model: m.id, backend: offending.model });
  }
  return out;
}

export function loadCharConfig(): Promise<CharConfig | null> {
  if (inflight) return inflight;
  inflight = (async () => {
    const now = Date.now();
    // Warm + within the TTL → trust the cache, skip the stat entirely.
    if (cache && now - lastCheckAt < RELOAD_TTL_MS) return cache.config;
    const mtimeMs = await statMtime();
    lastCheckAt = now;
    // Unchanged since we cached it (covers present AND absent) → reuse.
    if (cache && cache.mtimeMs === mtimeMs) return cache.config;
    // New/changed/first-load → re-read. A malformed file throws here and we
    // leave the cache untouched, so the next call retries after a fix.
    const config = await readAndValidate();
    cache = { config, mtimeMs };
    return config;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Force an immediate re-read on the next load — used by the Reload button and
 * by every admin edit after it writes the file. */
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
  const cfg = await loadCharConfig();
  if (!cfg || !cfg.extractionModelId) return null;
  const m = cfg.catalog.find((x) => x.id === cfg.extractionModelId);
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
}
interface AdminBackendView {
  credential: string;
  model: string;
  priority: number;
  /** False when this backend references a credential that doesn't exist. */
  credentialResolved: boolean;
  /** Operator-declared real COGS for this backend (Item 11), if set. */
  cost?: CatalogPrice;
}
interface AdminModelView {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  showToUsers: boolean;
  inputPerMillion: number;
  outputPerMillion: number;
  contextWindow?: number;
  /** Whether this model forces structured output for memory extraction (Concern 1). */
  structuredOutput: boolean;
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
  return {
    ok: true,
    present: true,
    defaultModelId: cfg.defaultModelId,
    extractionModelId: cfg.extractionModelId,
    credentials: Object.values(cfg.credentials).map((c) => ({
      name: c.name,
      provider: c.provider,
      hasKey: Boolean(c.apiKey),
      hasReverseProxy: Boolean(c.reverseProxy?.trim()),
    })),
    catalog: cfg.catalog.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      enabled: m.enabled,
      showToUsers: m.showToUsers,
      inputPerMillion: m.price.inputPerMillion,
      outputPerMillion: m.price.outputPerMillion,
      contextWindow: m.contextWindow,
      structuredOutput: Boolean(m.structuredOutput),
      backends: m.backends.map((b) => ({
        credential: b.credential,
        model: b.model,
        priority: b.priority,
        credentialResolved: Boolean(cfg!.credentials[b.credential]),
        cost: b.cost,
      })),
    })),
  };
}

/** Browser-safe projection: enabled + shown models, prices, no backends/keys. */
export async function getPublicCatalog(): Promise<PublicModel[]> {
  const cfg = await loadCharConfig();
  if (!cfg) return [];
  return cfg.catalog
    .filter((m) => m.enabled && m.showToUsers)
    .map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      inputPerMillion: m.price.inputPerMillion,
      outputPerMillion: m.price.outputPerMillion,
      contextWindow: m.contextWindow,
    }));
}

// --- admin mutations (write-back + hot reload) ------------------------------

// Apply a structural edit to the YAML and persist it. We parse the RAW file
// (keeping the user's field shape), mutate the plain object, RE-VALIDATE the
// result (so a bad edit can never reach disk), then dump + atomically replace
// the file and force a reload. js-yaml doesn't preserve comments, so a dashboard
// edit reformats the file — the documented template lives in
// data/char-models.example.yaml.
const MANAGED_HEADER =
  "# Char managed-inference catalog.\n" +
  "# Edited via the admin \"Char models\" page (hand-edits are fine too — changes\n" +
  "# hot-reload within a few seconds). Field docs: data/char-models.example.yaml.\n\n";

async function mutateCatalog(
  mutate: (root: Record<string, unknown>) => void
): Promise<AdminCatalogView> {
  let raw: string;
  try {
    raw = await fs.readFile(CONFIG_PATH, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error("No data/char-models.yaml to edit.");
    throw err;
  }
  const root = yaml.load(raw, { filename: CONFIG_PATH });
  if (!root || typeof root !== "object" || Array.isArray(root))
    throw new Error("Config root is not a mapping.");
  const obj = root as Record<string, unknown>;
  mutate(obj);
  validateConfig(obj); // throws LOUD if the edit produced something invalid
  const out = MANAGED_HEADER + yaml.dump(obj, { lineWidth: 100, noRefs: true });
  await fs.mkdir(path.dirname(CONFIG_PATH), { recursive: true });
  const tmp = `${CONFIG_PATH}.tmp`;
  await fs.writeFile(tmp, out, "utf-8");
  await fs.rename(tmp, CONFIG_PATH);
  await reloadCharConfig();
  return getAdminCatalogView();
}

function catalogArray(root: Record<string, unknown>): Array<Record<string, unknown>> {
  if (!Array.isArray(root.catalog)) throw new Error("catalog is not a list");
  return root.catalog as Array<Record<string, unknown>>;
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

/** Enable/disable a model. Disabling the current default repoints it to the
 * first remaining enabled model (or clears it) so the file stays valid. */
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
    [arr[i], arr[j]] = [arr[j], arr[i]];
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
    [arr[i], arr[j]] = [arr[j], arr[i]];
    arr.forEach((b, idx) => (b.priority = idx + 1));
  });
}
