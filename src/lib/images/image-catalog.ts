// The image-generation model catalog (community slice 2b, image-generator.md §2)
// — a SEPARATE singleton JSONB doc (`image_catalog`), same machinery as the
// managed-inference catalog (item #17 / billing/char-catalog.ts): Postgres is the
// source of truth, the YAML file (`data/image-models.yaml`) is SEED-ONLY plus a
// runtime fallback, credentials are encrypted at rest (crypto/secret-box), prices
// stay plaintext, and every replica converges through the doc's `updated_at`
// probe. Deliberately NOT a bolt-on to char_catalog: an image model's row shape
// (per-image price, render params, checkpoint) shares almost nothing with a text
// model's (per-token price, sampling, context window).
//
// The DISPLAY-NAME SEAM (architecture §11.1): users only ever see the public
// projection — display name + hint tag + price. Provider, checkpoint, and render
// params never serialize to the client.
// ponytail: no admin UI — one model; roster edits are a YAML edit + `npm run
// image-catalog:seed -- --force` (the char_catalog reimport pattern). Build the
// editor when the roster outgrows a YAML edit (~4+ models).

import { promises as fs } from "fs";
import path from "path";
import yaml from "js-yaml";
import { z } from "zod";
import { numEnv } from "@/lib/env-flags";
// The ONE house-margin knob. Imported rather than re-typed so raising it moves
// images with the token catalogs (fragility rule 3).
import { MARGIN_TARGET } from "@/lib/billing/margin-policy";
import { decryptString, encryptString } from "@/lib/crypto/secret-box";
import { imageScreenPriceMicro } from "@/lib/images/screen-price";
import type { PublicImageModel } from "@/lib/validators";

// --- shape (zod is the validator at BOTH external boundaries — the stored JSONB
// doc and the YAML seed file — fragility rule 4; the TS types derive from it,
// rule 11) -------------------------------------------------------------------

/** The image providers that exist — a discriminated union on `provider`, one
 *  arm per wire protocol, sharing the render-param core so the generation flow
 *  never narrows. Adding an arm makes the render seam's switch
 *  (`images/render.ts`) a COMPILE error until the new case is written, which is
 *  the whole open/closed guarantee — `generate.ts` is never edited to add one.
 *  (Naming the seam function here would trip the spend guard's substring scan —
 *  scripts/spend-guard-tests.mjs — which is working as intended.) */
const renderParams = {
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  steps: z.number().int().positive(),
  guidance: z.number().positive(),
  /** novita: an A1111 name ("DPM++ 2M Karras"); runpod: a ComfyUI
   *  sampler_name ("dpmpp_2m") — the scheduler is its own field there. */
  sampler: z.string().min(1),
};

const novitaBackendSchema = z.object({
  provider: z.literal("novita"),
  /** Name of an entry in the (encrypted) credentials block. */
  credential: z.string().min(1),
  /** The real upstream model_name — never reaches the browser. */
  checkpoint: z.string().min(1),
  params: z.object(renderParams),
});

/** ComfyUI KSampler schedulers a runpod row may name. */
export const COMFY_SCHEDULERS = ["normal", "karras", "exponential", "sgm_uniform", "simple", "ddim_uniform", "beta"] as const;
/** Loader head a checkpoint file needs — a property of the FILE (what its
 *  safetensors bundles), not of the prompt style. See comfy-workflow.ts. */
export const COMFY_FAMILIES = ["sdxl", "anima", "krea2"] as const;

/** A worker-comfyui serverless endpoint (runpod-image-generation.md §3.2). */
const runpodBackendSchema = z
  .object({
    provider: z.literal("runpod"),
    credential: z.string().min(1),
    /** Serverless endpoint id — plaintext (useless without the key); per row so a
     *  second pool (48 GB class) is one more row, not a schema change. */
    endpointId: z.string().min(1),
    /** Filename under models/checkpoints (sdxl) or models/diffusion_models. */
    checkpoint: z.string().min(1),
    family: z.enum(COMFY_FAMILIES),
    /** models/text_encoders + models/vae filenames — anima/krea2 only. */
    textEncoder: z.string().min(1).optional(),
    vae: z.string().min(1).optional(),
    /** SDXL clip skip (Pony: 2). Absent/1 = untouched. */
    clipSkip: z.number().int().min(1).max(12).optional(),
    params: z.object({ ...renderParams, scheduler: z.enum(COMFY_SCHEDULERS) }),
  })
  .refine((b) => b.family === "sdxl" || (b.textEncoder !== undefined && b.vae !== undefined), {
    message: "anima/krea2 rows need textEncoder + vae (diffusion-only files)",
  });

/** Venice's largest side and its step ceiling on the SDXL/Illustrious rows
 *  (docs.venice.ai image/generate; WAI caps at 30 steps). Refined here so a
 *  row that would 400 at the provider fails at catalog load instead. */
export const VENICE_MAX_SIDE = 1280;
export const VENICE_MAX_STEPS = 30;

/** Venice (api.venice.ai) — a hosted, fixed-roster, synchronous SDXL host.
 *  `checkpoint` is Venice's own model id ("wai-Illustrious", "lustify-v8").
 *  No img2img: a Venice row must not list the `img2img` capability (refined
 *  on the model below). docs/operations/image-provider-options.md §3. */
const veniceBackendSchema = z
  .object({
    provider: z.literal("venice"),
    credential: z.string().min(1),
    checkpoint: z.string().min(1),
    params: z.object(renderParams),
  })
  .refine((b) => b.params.width <= VENICE_MAX_SIDE && b.params.height <= VENICE_MAX_SIDE && b.params.steps <= VENICE_MAX_STEPS, {
    message: `venice rows: width/height ≤ ${VENICE_MAX_SIDE}, steps ≤ ${VENICE_MAX_STEPS}`,
  });

/** fal.ai `fal-ai/lora` — any Stable Diffusion checkpoint by URL or Hugging
 *  Face id, synchronous, with img2img via `/image-to-image`. `checkpoint` is
 *  that `model_name`; `params.sampler` is fal's scheduler name ("DPM++ 2M
 *  Karras", "Euler A"). docs/operations/image-provider-options.md §3. */
const falBackendSchema = z.object({
  provider: z.literal("fal"),
  credential: z.string().min(1),
  checkpoint: z.string().min(1),
  /** The base architecture fal loads the checkpoint as. */
  architecture: z.enum(["sd", "sdxl"]).default("sdxl"),
  params: z.object(renderParams),
});

const imageBackendSchema = z.discriminatedUnion("provider", [
  novitaBackendSchema,
  runpodBackendSchema,
  veniceBackendSchema,
  falBackendSchema,
]);
export type ImageBackend = z.infer<typeof imageBackendSchema>;
export type RunpodBackend = Extract<ImageBackend, { provider: "runpod" }>;
export type VeniceBackend = Extract<ImageBackend, { provider: "venice" }>;
export type FalBackend = Extract<ImageBackend, { provider: "fal" }>;
export type ImageProvider = ImageBackend["provider"];

// The two wallet wire strings a metered image generation writes: the reserve's
// `model` prefix and the ledger-meta `kind`. WRITTEN by images/generate.ts, READ
// by the admin Images analytics tab — one declaration so the writer and the
// money query can't drift apart (fragility rule 3).
export const IMAGE_RESERVE_MODEL_PREFIX = "image:";
export const IMAGE_LEDGER_META_KIND = "image_generation";

/** What a backend can do beyond txt2img. `img2img` is what every current row
 *  supports (the studio's reference path); `lora` / `ip_adapter` are declared
 *  now so the renderer can branch on them later without a schema change —
 *  nothing reads them yet. */
export const IMAGE_MODEL_CAPABILITIES = ["img2img", "lora", "ip_adapter"] as const;
export type ImageModelCapability = (typeof IMAGE_MODEL_CAPABILITIES)[number];

export const imageModelSchema = z.object({
  /** Branded catalog id, e.g. "realistic". */
  id: z.string().min(1),
  /** Display name users see. */
  name: z.string().min(1),
  /** e.g. "photorealistic" — the ONLY routing hint users ever see. */
  hintTag: z.string().min(1),
  /** Studio quality tier this model belongs to. Default "ultra" so the styled
   *  roster needs no YAML edits; only the fast-draft models opt into
   *  "standard" (currently `quick`). */
  tier: z.enum(["standard", "ultra"]).default("ultra"),
  enabled: z.boolean(),
  /** RENDER price per image, µUSD, as written in the catalog. The LOADER
   *  returns the ALL-IN price — this plus the screen's share
   *  (`imageScreenPriceMicro()`, screen-price.ts) — so every reader of a loaded
   *  row (hold, settle, gates, buttons) sees one number. The write-path checks
   *  (`assertLiveCostsMeasured`) run on the raw render price. */
  priceMicroPerImage: z.number().int().nonnegative(),
  /** Operator-declared RENDER COGS per image, µUSD — margin analytics only.
   *  The settle adds the screen's actual cost on top (deliver.ts). */
  costMicroPerImage: z.number().int().nonnegative().optional(),
  /** Branches the prompt-derivation task's format instruction (§11.1). */
  promptFormat: z.enum(["booru", "prose"]),
  /** FLUX-class models refuse hardcore content; a UX + screen hint. */
  explicitCapable: z.boolean(),
  /** Prepended server-side at generation; never part of the user's prompt. */
  qualityPrefix: z.string().optional(),
  /** Appended server-side to the negative prompt. */
  negativeDefault: z.string().optional(),
  /** Defaulted so existing DB docs and YAML rows need no edit. The studio's
   *  default-reference gate requires `img2img`. */
  capabilities: z.array(z.enum(IMAGE_MODEL_CAPABILITIES)).default(["img2img"]),
  // ponytail: single backend per model; add a priority list when a second image
  // provider exists.
  backend: imageBackendSchema,
}).refine((m) => m.backend.provider !== "venice" || !m.capabilities.includes("img2img"), {
  message: "venice has no img2img — the row must declare `capabilities: []`",
  path: ["capabilities"],
});

const imageCatalogConfigSchema = z.object({
  /** credential name → API key. May be empty pre-configuration; the real
   *  provider path fails cleanly on a missing key, the fake seam never needs one. */
  credentials: z.record(z.string(), z.string()).default({}),
  catalog: z.array(imageModelSchema),
});

export type ImageModel = z.infer<typeof imageModelSchema>;
export type ImageCatalogConfig = z.infer<typeof imageCatalogConfigSchema>;

/** The catalog as PERSISTED in Postgres — credentials encrypted, rest plaintext. */
export interface StoredImageCatalogDoc {
  credentials_enc?: string;
  catalog: unknown[];
}

/** What the browser may see (the display-name seam): nothing that routes. The
 *  shape is declared ONCE, in the client-safe `lib/validators.ts` (rule 11) —
 *  the studio parses it back with the same schema. */
export type { PublicImageModel };

// --- loader (mirrors char-catalog: DB doc → YAML fallback, TTL + probe) ------

const CATALOG_TABLE = "image_catalog";
const CATALOG_KEY = "global";
const RELOAD_TTL_MS = numEnv(process.env.CHAR_IMAGE_MODELS_RELOAD_TTL_MS, 5000);
// Known build warning tolerated here for the same reason as char-catalog.ts's
// CONFIG_PATH (env-overridable runtime read; see the comment there).
const CONFIG_PATH =
  process.env.CHAR_IMAGE_MODELS_CONFIG ?? path.join(process.cwd(), "data", "image-models.yaml");

interface CatalogCache {
  config: ImageCatalogConfig | null;
  source: "db" | "file";
  token: number | null;
}
let cache: CatalogCache | null = null;
let lastCheckAt = 0;
let inflight: Promise<ImageCatalogConfig | null> | null = null;

function fromStoredDoc(stored: StoredImageCatalogDoc): unknown {
  const credentials = stored.credentials_enc
    ? (JSON.parse(decryptString(stored.credentials_enc)) as Record<string, unknown>)
    : {};
  const { credentials_enc: _enc, ...rest } = stored;
  void _enc;
  return { ...rest, credentials };
}

function toStoredDoc(cfg: ImageCatalogConfig): StoredImageCatalogDoc {
  const { credentials, ...rest } = cfg;
  return {
    ...rest,
    // Omit the block entirely when there are no credentials — a doc written by a
    // credential-less environment (tests, pre-config) then needs no key agreement.
    ...(Object.keys(credentials).length
      ? { credentials_enc: encryptString(JSON.stringify(credentials)) }
      : {}),
  };
}

function validateConfig(raw: unknown): ImageCatalogConfig {
  const r = imageCatalogConfigSchema.safeParse(raw);
  if (!r.success) {
    const detail = r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid image catalog: ${detail}`);
  }
  const seen = new Set<string>();
  for (const m of r.data.catalog) {
    if (seen.has(m.id)) throw new Error(`Invalid image catalog: duplicate model id "${m.id}"`);
    seen.add(m.id);
  }
  // Plan R4/N7 — FLAG on every load (including the boot-time DB read), so a
  // roster that lost its measured cost is loud even on a replica that only
  // reads. The matching REJECT lives on the write paths below; splitting them
  // is the char-catalog posture (assertPriceCoversDeclaredCosts): an existing
  // doc must keep loading, only a NEW edit is refused.
  const missing = liveModelsMissingCost(r.data);
  if (missing.length)
    console.warn(
      `[image-catalog] enabled model(s) ${missing.join(", ")} declare no costMicroPerImage — their spend is INVISIBLE to margin analytics (DebitCogs "none"). See docs/operations/image-model-pricing.md.`
    );
  // Same FLAG/REJECT split for a dangling credential reference: an existing doc
  // must keep loading (the R4/N7 posture above), but it must be LOUD — every
  // enabled model in this state fails 100% of its generations at request time.
  // Fire-and-forget lazy import: validateConfig is sync and the Sentry SDK must
  // never be pulled eagerly (the logUpstreamError pattern).
  const noCred = modelsMissingCredential(r.data);
  if (noCred.length) {
    console.error(
      `[image-catalog] enabled model(s) ${noCred.join(", ")} reference a credential key that is NOT in \`credentials\` — every generation on them fails ("credential is not configured"). Reseed or fix the doc; new writes of this shape are rejected.`
    );
    void import("@/lib/report-error")
      .then((m) =>
        m.reportError(
          "image-catalog.missing-credential",
          new Error(`enabled image model(s) reference a missing credential: ${noCred.join(", ")}`),
        ),
      )
      .catch(() => {});
  }
  return r.data;
}

/** Enabled ("live") image models with no measured per-image COGS. Images have no
 * published price feed, so an unmeasured model debits with `DebitCogs` "none"
 * and drops out of `pricedDebitPredicateSql` — exactly the G3 blind spot. Pure;
 * exported for the catalog test. */
export function liveModelsMissingCost(cfg: ImageCatalogConfig): string[] {
  return cfg.catalog.filter((m) => m.enabled && m.costMicroPerImage == null).map((m) => m.id);
}

/** Enabled image models priced under the house margin, as `id (actual×)`.
 *
 * Images were the ONE product where the house rule lived only in prose
 * (`image-model-pricing.md`: "sell = 2× measured Novita cost") — nothing read
 * `MARGIN_TARGET`, so when the owner raised it to 3× on 2026-08-16 every image
 * model would have quietly stayed at 2× while the token catalogs moved. A
 * policy constant that half the products ignore is not a policy. Pure; exported
 * for the catalog test. */
export function liveModelsUnderTarget(cfg: ImageCatalogConfig): string[] {
  return cfg.catalog
    .filter((m) => m.enabled && m.costMicroPerImage != null && m.costMicroPerImage > 0)
    .map((m) => ({ id: m.id, ratio: m.priceMicroPerImage / (m.costMicroPerImage ?? 1) }))
    // Tolerance for the round-UP step: a price rounded up to a tidy figure can
    // land a hair under target on an awkward cost, and that is not a violation.
    .filter(({ ratio }) => ratio < MARGIN_TARGET - 0.005)
    .map(({ id, ratio }) => `${id} (${ratio.toFixed(2)}×)`);
}

/** Enabled models whose `backend.credential` names a key ABSENT from
 * `credentials` — a statically-dead configuration: every generation throws
 * "credential is not configured" at request time (a leaked test fixture shipped
 * exactly this on 2026-08-21 and 502ed the studio). Pure; exported for the
 * catalog test. */
export function modelsMissingCredential(cfg: ImageCatalogConfig): string[] {
  return cfg.catalog
    .filter((m) => m.enabled && !cfg.credentials[m.backend.credential])
    .map((m) => `${m.id} (→ ${m.backend.credential})`);
}

/** REJECT half of the above: refuse to WRITE a catalog whose live models can't
 * be margin-watched, that sells under the house margin, or whose enabled models
 * reference a credential that doesn't exist. Runs on seed + `--force` reimport
 * (both on the deploy path), never on a read. */
function assertLiveCostsMeasured(cfg: ImageCatalogConfig): ImageCatalogConfig {
  const noCred = modelsMissingCredential(cfg);
  if (noCred.length)
    throw new Error(
      `Invalid image catalog: enabled model(s) ${noCred.join(", ")} reference a credential key that is not in \`credentials\` — every generation would fail at request time ("credential is not configured"). Add the key or disable the model.`
    );
  const missing = liveModelsMissingCost(cfg);
  if (missing.length)
    throw new Error(
      `Invalid image catalog: enabled model(s) ${missing.join(", ")} have no costMicroPerImage — image spend would be invisible to every margin guard (margin-integrity-plan R4). Measure it (docs/operations/image-model-pricing.md) or disable the model.`
    );
  const under = liveModelsUnderTarget(cfg);
  if (under.length)
    throw new Error(
      `Invalid image catalog: enabled model(s) ${under.join(", ")} sell below the ${MARGIN_TARGET}× house margin (MARGIN_TARGET, src/lib/billing/margin-policy.ts). Raise priceMicroPerImage to ceil(costMicroPerImage × ${MARGIN_TARGET}) or disable the model.`
    );
  return cfg;
}

async function probeDbVersion(): Promise<number | null> {
  try {
    const { readDocVersion } = await import("@/lib/db/doc-store");
    return await readDocVersion(CATALOG_TABLE, CATALOG_KEY);
  } catch (err) {
    if ((err as { code?: string }).code !== "42P01") {
      console.warn("[image-catalog] DB probe failed; falling back to YAML seed:", err);
    }
    return null;
  }
}

async function readDbConfig(): Promise<ImageCatalogConfig> {
  const { readDoc } = await import("@/lib/db/doc-store");
  const stored = await readDoc<StoredImageCatalogDoc>(CATALOG_TABLE, CATALOG_KEY);
  if (!stored) throw new Error("image_catalog doc vanished between probe and read");
  return validateConfig(fromStoredDoc(stored));
}

async function readRawFromFile(): Promise<unknown | null> {
  let text: string;
  try {
    text = await fs.readFile(CONFIG_PATH, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const root = yaml.load(text, { filename: CONFIG_PATH });
  if (!root || typeof root !== "object" || Array.isArray(root))
    throw new Error("Image catalog root is not a mapping.");
  return root;
}

async function statMtime(): Promise<number | null> {
  try {
    return (await fs.stat(CONFIG_PATH)).mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Load the catalog: DB doc when present (authoritative), else the YAML seed
 *  file, else null. A PRESENT-but-malformed config in either source throws LOUD
 *  and is not cached. Single-flight + TTL'd `updated_at` probe, exactly like
 *  char-catalog — replicas converge within RELOAD_TTL_MS of an edit. */
export function loadImageCatalog(): Promise<ImageCatalogConfig | null> {
  if (inflight) return inflight;
  inflight = (async () => {
    const now = Date.now();
    if (cache && now - lastCheckAt < RELOAD_TTL_MS) return priced(cache.config);
    lastCheckAt = now;

    const dbVersion = await probeDbVersion();
    if (dbVersion !== null) {
      if (cache && cache.source === "db" && cache.token === dbVersion) return priced(cache.config);
      const config = await readDbConfig();
      cache = { config, source: "db", token: dbVersion };
      return priced(config);
    }

    const mtimeMs = await statMtime();
    if (cache && cache.source === "file" && cache.token === mtimeMs) return priced(cache.config);
    const raw = await readRawFromFile();
    const config = raw ? validateConfig(raw) : null;
    cache = { config, source: "file", token: mtimeMs };
    return priced(config);
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** The ONE fold that makes the image price all-in (screen-price.ts header):
 *  every loaded row's `priceMicroPerImage` = catalog render price + the screen's
 *  share. Applied on the way OUT of the cache, never into it — the raw doc is
 *  what validation and the admin seed compare, and the screen price has its own
 *  memo keyed on the (repinnable) screen model. */
async function priced(raw: ImageCatalogConfig | null): Promise<ImageCatalogConfig | null> {
  if (!raw) return null;
  // The market-tracked render cost first (image-cost-auto.ts): it REPLACES the
  // YAML's cost + price on Venice rows, then the screen share stacks on top.
  // Unreadable → the YAML price stands (reported, never thrown into a render).
  const { applyImageAutoCosts, readImageAutoCosts } = await import("@/lib/images/image-cost-auto");
  const auto = raw.catalog.some((m) => m.enabled && m.backend.provider === "venice")
    ? await readImageAutoCosts().catch((err: unknown) => {
        if ((err as { code?: string }).code !== "42P01")
          void import("@/lib/report-error").then((m) => m.reportError("images.catalog/cost-auto-read", err)).catch(() => {});
        return {};
      })
    : {};
  const config = applyImageAutoCosts(raw, auto);
  const screenMicro = await imageScreenPriceMicro();
  if (screenMicro === 0) return config;
  return {
    ...config,
    catalog: config.catalog.map((m) => ({ ...m, priceMicroPerImage: m.priceMicroPerImage + screenMicro })),
  };
}

/** Drop the cache so the next load re-probes (used after seed/reimport). */
export function reloadImageCatalog(): Promise<ImageCatalogConfig | null> {
  cache = null;
  lastCheckAt = 0;
  inflight = null;
  return loadImageCatalog();
}

/** Resolve a branded image-model id — ENABLED models only. */
export async function resolveImageModel(id: string): Promise<ImageModel | null> {
  const cfg = await loadImageCatalog();
  const m = cfg?.catalog.find((x) => x.id === id);
  return m && m.enabled ? m : null;
}

/** The API key for a model's backend credential, or "" when unconfigured — the
 *  real provider path fails cleanly on ""; the fake seam never reads it. */
export async function imageCredentialKey(model: ImageModel): Promise<string> {
  const cfg = await loadImageCatalog();
  return cfg?.credentials[model.backend.credential] ?? "";
}

/** The browser-safe roster (enabled models only) — id, display name, hint tag,
 *  price, explicit capability, prompt format. Checkpoint/provider/params NEVER
 *  serialize here; this projection is the ONLY thing that reaches a client. */
export async function getPublicImageCatalog(): Promise<PublicImageModel[]> {
  const cfg = await loadImageCatalog();
  if (!cfg) return [];
  return cfg.catalog.filter((m) => m.enabled).map(toPublicImageModel);
}

/** The projection itself, so a caller that already resolved a model (the library
 *  listing, joining rows to display names) doesn't reload the whole roster. */
export function toPublicImageModel(m: ImageModel): PublicImageModel {
  return {
    id: m.id,
    name: m.name,
    hintTag: m.hintTag,
    tier: m.tier,
    priceMicroPerImage: m.priceMicroPerImage,
    explicitCapable: m.explicitCapable,
    promptFormat: m.promptFormat,
  };
}

// --- seeding (YAML → Postgres), the char-catalog pattern ---------------------

/** Idempotent boot seed: import the YAML seed into Postgres IF the doc is
 *  absent. Absent-only inside the advisory lock — admin/operator edits in the DB
 *  are never clobbered by a boot. */
export async function seedImageCatalogIfAbsent(): Promise<{ seeded: boolean; reason: string }> {
  const { readDoc, mutateDoc } = await import("@/lib/db/doc-store");
  if (await readDoc<StoredImageCatalogDoc>(CATALOG_TABLE, CATALOG_KEY))
    return { seeded: false, reason: "already-present" };
  const raw = await readRawFromFile();
  if (!raw) return { seeded: false, reason: "no-seed-file" };
  const doc = toStoredDoc(assertLiveCostsMeasured(validateConfig(raw))); // fail LOUD before it lands
  await mutateDoc<StoredImageCatalogDoc>(CATALOG_TABLE, CATALOG_KEY, (cur) => cur ?? doc);
  await reloadImageCatalog();
  return { seeded: true, reason: "seeded-from-file" };
}

/** Force-import the YAML seed, OVERWRITING the DB doc (operator action:
 *  `npm run image-catalog:seed -- --force`). Validates first (fail LOUD). */
export async function reimportImageCatalogFromFile(): Promise<{ imported: boolean; reason: string }> {
  const raw = await readRawFromFile();
  if (!raw) return { imported: false, reason: "no-seed-file" };
  const doc = toStoredDoc(assertLiveCostsMeasured(validateConfig(raw)));
  const { writeDoc } = await import("@/lib/db/doc-store");
  await writeDoc<StoredImageCatalogDoc>(CATALOG_TABLE, CATALOG_KEY, doc);
  await reloadImageCatalog();
  return { imported: true, reason: "imported-from-file" };
}
