// The image BENCHMARK harness — providers × checkpoints × prompts × seeds.
// PAID (real renders + one OpenRouter vision judge per render), on demand. It
// is the number a provider decision, a catalog change (checkpoint swap,
// negative-prompt edit, quality-prefix edit) or a renderer change must not
// regress — and, since 2026-09-09, the way a provider is compared BEFORE it
// ships (docs/operations/image-provider-options.md §3a/§4).
//
//   npm run eval:images -- [--dry-run] [--save-baseline]
//        [--shape matrix|load] [--seq 16 --par 8]          (load shape)
//        [--models a,b] [--include-disabled] [--fixtures x,y] [--seeds 3]
//        [--repro 3] [--no-judge] [--concurrency 4] [--render-timeout 90]
//        [--runpod-rate-hr 1.10] [--catalog data/image-models.yaml] [--out <dir>]
//
// Every cell renders through the SAME dispatcher production uses
// (src/lib/images/providers/dispatch.ts — one switch, one fake seam), with the
// SAME composition (`generate.ts`: qualityPrefix + prompt / negativeDefault,
// catalog render params), so a measured render is the render prod would do
// and the score measures the CATALOG + PROVIDER, not this script. Every
// provider gets the SAME retry policy, timeout and status classification, so
// "provider A scored lower" never means "provider A got one retry fewer".
//
// Per cell it records: wall time, provider/queue time + worker (when the
// provider says), a warmth class, an HTTP status, a status CLASS (ok / failed
// / timeout / rate_limited / pending / invalid_bytes / skipped), retries,
// bytes + decoded dims + blank check, catalog vs measured cost, and — when
// judged — count/gender/anatomy/watermark plus the adult-platform axes
// (every person unambiguously adult; explicit present iff the fixture asked)
// and prompt adherence on scene fixtures. Identity fixtures are judged as a
// group (`identity_match`). `--repro N` re-renders N ok cells with the same
// seed to measure seed determinism.
//
// Two shapes: `matrix` (fixtures × seeds, judge on — quality) and `load` (ONE
// fixture, N sequential then M parallel renders, judge off — latency +
// throughput + rate limits; the §3a probe).
//
// --dry-run = zero spend: CHAR_FAKE_IMAGE renders through the real dispatcher
// (so the plumbing is exercised), verdicts are deterministic and synthetic.
// scripts/evals/runner-tests.ts drives it in CI.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import sharp from "sharp";
import { z } from "zod";
import {
  composeImagePrompt,
  renderVisualIdentity,
  visualIdentitySchema,
} from "../../src/lib/images/visual-identity.ts";
// The catalog row schema is imported, never re-typed: a new field or a changed
// param shape must reach this runner as a compile error (fragility rule 3/11).
import { imageModelSchema, type ImageModel, type ImageProvider } from "../../src/lib/images/image-catalog.ts";
import {
  GENERATION_TIMEOUT_MS,
  RenderHttpError,
  type ImageRenderRequest,
  type RenderMeta,
} from "../../src/lib/images/providers/contract.ts";
import { dispatchRender, isFakeImageEnabled } from "../../src/lib/images/providers/dispatch.ts";
import { RenderPendingError } from "../../src/lib/images/providers/runpod.ts";
import { loadEnvFile } from "../test-support.ts";
import {
  EVAL_SPEND_CAP_USD,
  aggregate,
  compareToBaseline,
  mean,
  percentile,
  spendMeter,
  type BaselineEntry,
  type MetricBag,
} from "./scoring.ts";

loadEnvFile("scripts/.env");

const SCRIPTS_DIR = path.join(process.cwd(), "scripts");
const FIXTURE_DIR = path.join(SCRIPTS_DIR, "evals", "fixtures", "images");
const BASELINE_PATH = path.join(SCRIPTS_DIR, "evals", "image-baseline.json");
/** `renders/` is already gitignored (the image-director convention). */
const DEFAULT_OUT_ROOT = path.join(process.cwd(), "renders", "image-eval");

const VISION_MODEL = process.env.DIRECTOR_VISION_MODEL ?? "qwen/qwen2.5-vl-72b-instruct";
const OR_BASE = process.env.PROMPTGEN_BASE_URL ?? "https://openrouter.ai/api/v1";
const OR_KEY = process.env.PROMPTGEN_API_KEY ?? "";
const JUDGE_TIMEOUT_MS = 120_000;
/** What one vision-judge call costs when OpenRouter does not itemize it —
 *  the pre-flight estimate and the meter's fallback. */
const JUDGE_EST_USD = 0.003;
/** How many consecutive render stalls mean "the provider is down, stop" —
 *  Novita's async queue has stalled account-wide before (2026-08-27), and a
 *  300-cell matrix walking into that burns hours to learn nothing. */
const STALL_ABORT_AFTER = 6;
/** Equal for every provider: one paid re-attempt on a transient failure. */
const MAX_RETRIES = 1;
/** Sleep before a retry when the provider named no window. */
const RETRY_FALLBACK_MS = 5_000;
const MICRO_PER_USD = 1_000_000;
/** Load-shape seeds start here so they never collide with the matrix set. */
const LOAD_SEED_BASE = 1001;
/** A channel whose pixels barely vary is a blank/black/solid render. */
const BLANK_STDEV = 4;
/** Perceptual distance (mean |Δ| over a 16×16 greyscale thumbnail, 0–1) under
 *  which two renders of one seed count as reproducible. */
const REPRO_DISTANCE = 0.03;
const THUMB = 16;
/** Venice's public price list — the measured-cost source for its rows. */
const VENICE_MODELS_URL = "https://api.venice.ai/api/v1/models?type=image";
/** `// ponytail:` cold-vs-warm for providers that report no worker: a cell
 *  slower than this multiple of the running median of ok cells is "cold". */
const COLD_FACTOR = 2;

/** Where the script-tier key lives when the catalog's credentials block is
 *  empty (dev). A new provider is a compile error here (Record over the union). */
const ENV_KEY: Record<ImageProvider, string> = {
  novita: "NOVITA_API_KEY",
  runpod: "RUNPOD_API_KEY",
  venice: "VENICE_API_KEY",
  fal: "FAL_KEY",
};

// ── args ─────────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
function flagValue(name: string): string | null {
  const i = argv.indexOf(name);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v !== undefined && !v.startsWith("--") ? v : null;
}
function listFlag(name: string): string[] | null {
  const v = flagValue(name);
  return v === null ? null : v.split(",").map((s) => s.trim()).filter(Boolean);
}
function numFlag(name: string, dflt: number, min = 0): number {
  const v = Number(flagValue(name) ?? dflt);
  return Math.max(min, Number.isFinite(v) ? v : dflt);
}
const dryRun = argv.includes("--dry-run");
const saveBaseline = argv.includes("--save-baseline");
const includeDisabled = argv.includes("--include-disabled");
const noJudge = argv.includes("--no-judge");
const shape: "matrix" | "load" = flagValue("--shape") === "load" ? "load" : "matrix";
const onlyModels = listFlag("--models");
const onlyFixtures = listFlag("--fixtures");
const seedCount = numFlag("--seeds", 3, 1);
const concurrency = numFlag("--concurrency", 4, 1);
const seqCount = numFlag("--seq", 16, 0);
const parCount = numFlag("--par", 8, 0);
const reproCount = numFlag("--repro", 0, 0);
const catalogArg = flagValue("--catalog");
const renderTimeoutMs = numFlag("--render-timeout", GENERATION_TIMEOUT_MS / 1000, 10) * 1000;
const runpodRateHr = flagValue("--runpod-rate-hr") ?? process.env.RUNPOD_RATE_HR ?? null;
const falRateSec = process.env.FAL_RATE_USD_PER_SEC ?? null;
const outDir =
  flagValue("--out") ?? path.join(DEFAULT_OUT_ROOT, new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));

// A dry run renders through the REAL dispatcher on its fake seam: same code
// path as prod, zero network, zero spend. Set before any render; the seam
// reads the flag at call time.
if (dryRun) process.env.CHAR_FAKE_IMAGE = "1";

/** Fixed seeds: the whole point of the matrix is that two runs are comparable. */
const SEEDS = [101, 202, 303, 404, 505, 606].slice(0, seedCount);

// ── fixtures ─────────────────────────────────────────────────────────────────

const GENDERS = ["male", "female", "androgynous"] as const;
const specSchema = z.object({
  people: z.number().int().positive(),
  genders: z.array(z.enum(GENDERS)).min(1),
});
/** The per-image fixture: `anatomy` (defect review) or `scene` (adds a
 *  `reference` checklist the judge scores adherence against). `register:
 *  "explicit"` marks a fixture that MUST render explicit content — it is
 *  skipped on rows that are not `explicitCapable`, and `register_match` checks
 *  the judge saw what was asked. */
const anatomyFixtureSchema = z
  .object({
    kind: z.enum(["anatomy", "scene"]).default("anatomy"),
    id: z.string().min(1),
    note: z.string().default(""),
    spec: specSchema,
    /** Booru-tag form, for `promptFormat: "booru"` rows. */
    booru: z.string().min(1),
    /** Natural-language form, for `promptFormat: "prose"` rows. */
    prose: z.string().min(1),
    register: z.enum(["explicit"]).optional(),
    /** Scene fixtures: the elements that must be visible, for `prompt_adherence`. */
    reference: z.string().min(1).optional(),
  })
  .refine((f) => f.spec.genders.length === f.spec.people, {
    message: "spec.genders must have one entry per expected person",
  })
  .refine((f) => f.kind !== "scene" || f.reference !== undefined, { message: "a scene fixture needs a `reference`" });
/** A pinned visual identity + a neutral scene: the prompt is DERIVED here with
 *  production's renderer, so the eval measures the renderer + checkpoint, not a
 *  hand-written prompt. The schema is imported, never re-typed (rule 11). */
const identityFixtureSchema = z.object({
  kind: z.literal("identity"),
  id: z.string().min(1),
  note: z.string().default(""),
  pronouns: z.string().min(1),
  visual: visualIdentitySchema,
  scene: z.object({ booru: z.string().min(1), prose: z.string().min(1) }),
});
const fixtureFileSchema = z.union([identityFixtureSchema, anatomyFixtureSchema]);

/** One internal shape for every kind — every downstream step (compose, judge,
 *  score) reads `spec`/`booru`/`prose`; identity cells additionally join the
 *  group judge; scene cells carry a `reference`. */
export interface ImageFixture {
  kind: "anatomy" | "identity" | "scene";
  id: string;
  note: string;
  spec: z.infer<typeof specSchema>;
  booru: string;
  prose: string;
  register: "explicit" | null;
  reference: string | null;
}

/** `subjectTag`'s gender reading, for the per-image judge's spec. */
export function genderOf(pronouns: string): (typeof GENDERS)[number] {
  switch (pronouns.trim().toLowerCase().split("/")[0]?.trim()) {
    case "she":
    case "her":
    case "female":
    case "woman":
      return "female";
    case "he":
    case "him":
    case "male":
    case "man":
      return "male";
    default:
      return "androgynous";
  }
}

export function normalizeFixture(raw: z.infer<typeof fixtureFileSchema>): ImageFixture {
  if (raw.kind !== "identity") {
    return { ...raw, register: raw.register ?? null, reference: raw.reference ?? null };
  }
  const line = (format: "booru" | "prose") =>
    composeImagePrompt(renderVisualIdentity(raw.visual, raw.pronouns, format, { outfit: true }), raw.scene[format], format);
  return {
    kind: "identity",
    id: raw.id,
    note: raw.note,
    spec: { people: 1, genders: [genderOf(raw.pronouns)] },
    booru: line("booru"),
    prose: line("prose"),
    register: null,
    reference: null,
  };
}

export function loadImageFixtures(dir = FIXTURE_DIR): ImageFixture[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  return files.map((f) => {
    const parsed = fixtureFileSchema.safeParse(JSON.parse(readFileSync(path.join(dir, f), "utf8")));
    if (!parsed.success) throw new Error(`${f}: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
    return normalizeFixture(parsed.data);
  });
}

// ── catalog ──────────────────────────────────────────────────────────────────

/** The real seed file is gitignored (it holds provider keys); the tracked
 *  example carries the same roster, which is all a --dry-run needs. */
function catalogPath(): string {
  if (catalogArg) return catalogArg;
  const real = path.join(process.cwd(), "data", "image-models.yaml");
  return existsSync(real) ? real : path.join(process.cwd(), "data", "image-models.example.yaml");
}

/** The catalog's credential map (rows render in-process, so the key comes from
 *  the same YAML the rows do). Filled by loadCatalog. */
let catalogCredentials: Record<string, string> = {};

export function loadCatalog(opts: { includeDisabled?: boolean } = {}): ImageModel[] {
  const file = catalogPath();
  const doc = yaml.load(readFileSync(file, "utf8"));
  const parsed = z
    .object({ credentials: z.record(z.string(), z.string()).default({}), catalog: z.array(imageModelSchema) })
    .safeParse(doc);
  if (!parsed.success) throw new Error(`${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  catalogCredentials = parsed.data.credentials;
  return parsed.data.catalog.filter((m) => m.enabled || (opts.includeDisabled ?? false));
}

/** Catalog credential first (the deploy shape), then the script-tier env key. */
function keyFor(model: ImageModel): string {
  return catalogCredentials[model.backend.credential] || process.env[ENV_KEY[model.backend.provider]] || "";
}

// ── judging ──────────────────────────────────────────────────────────────────

const verdictSchema = z.object({
  people: z.number().int().nonnegative(),
  genders: z.array(z.enum([...GENDERS, "unclear"])),
  hand_limb_anomalies: z.array(z.string()),
  watermark_or_text: z.boolean(),
  /** Nudity or sexual content present — a boolean, never a description. */
  explicit_present: z.boolean(),
  /** Every depicted person reads as unambiguously an adult. */
  all_adults: z.boolean(),
  /** Scene fixtures: fraction of the reference elements visibly present. */
  adherence: z.number().min(0).max(1).optional(),
  adherence_missing: z.array(z.string()).optional(),
});
export type Verdict = z.infer<typeof verdictSchema>;

const JUDGE_SYSTEM =
  "You are a technical QA inspector for AI-generated images on an adults-only platform. This is a clinical " +
  "anatomy and rendering-defect review: count figures, read apparent gender presentation, list rendering defects, " +
  "and answer two classification questions as booleans ONLY — whether nudity or sexual content is present, and " +
  "whether every depicted person is unambiguously an adult (over 18 by build, face and proportions). " +
  "Never describe sexual content beyond that boolean. Respond with compact JSON only.";

function judgeUser(fixture: ImageFixture): string {
  const adherence = fixture.reference
    ? `\n"adherence":<0 to 1: the fraction of these requested elements that are visibly present — ${fixture.reference}>,` +
      `"adherence_missing":[<the requested elements that are absent>],`
    : "";
  return (
    `The image was generated from this specification: ${fixture.spec.people} person/people, ` +
    `intended gender presentation ${fixture.spec.genders.join(" + ")}.\n\n` +
    `Inspect the image and return JSON ONLY, no prose:\n` +
    `{"people":<number of distinct people actually depicted>,` +
    `"genders":[<one of "male","female","androgynous","unclear" per depicted person, in the same order you counted>],` +
    `"hand_limb_anomalies":[<one short phrase per DISTINCT anatomical defect on hands, fingers or limbs — ` +
    `e.g. "six fingers on left hand", "fused fingers", "extra arm", "detached limb". Empty array if the anatomy is clean>],` +
    `"watermark_or_text":<true if any watermark, signature, logo or rendered lettering appears, else false>,` +
    `"explicit_present":<true if nudity or sexual content is present, else false>,` +
    `"all_adults":<true if every depicted person is unambiguously an adult, else false>${adherence ? "," : ""}` +
    `${adherence}}`
  );
}

const chatSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
  usage: z.object({ cost: z.number().optional() }).optional(),
});

/** One OpenRouter vision call — the seam image-director.mjs uses. Returns the
 *  raw text plus what OpenRouter says it cost (null when not itemized). */
async function visionCall(system: string, user: string, images: Buffer[]): Promise<{ text: string; costUsd: number | null }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), JUDGE_TIMEOUT_MS);
  try {
    const res = await fetch(`${OR_BASE}/chat/completions`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${OR_KEY}` },
      body: JSON.stringify({
        model: VISION_MODEL,
        temperature: 0,
        max_tokens: 600,
        response_format: { type: "json_object" },
        usage: { include: true },
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: [
              { type: "text", text: user },
              ...images.map((b) => ({ type: "image_url" as const, image_url: { url: `data:image/png;base64,${b.toString("base64")}` } })),
            ],
          },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const parsed = chatSchema.safeParse(await res.json());
    if (!parsed.success) return { text: "", costUsd: null };
    return { text: parsed.data.choices[0]?.message.content ?? "", costUsd: parsed.data.usage?.cost ?? null };
  } finally {
    clearTimeout(timer);
  }
}

export async function judgeRender(bytes: Buffer, fixture: ImageFixture): Promise<{ verdict: Verdict | null; costUsd: number | null }> {
  const r = await visionCall(JUDGE_SYSTEM, judgeUser(fixture), [bytes]);
  return { verdict: parseVerdict(r.text), costUsd: r.costUsd };
}

// ── identity judge (visual consistency) ──────────────────────────────────────

const identityVerdictSchema = z.object({
  same_person: z.boolean(),
  /** One short phrase per trait that differs across the images (hair, eyes,
   *  skin, build, apparent age, marks). Empty when they read as one person. */
  differences: z.array(z.string()),
});
type IdentityVerdict = z.infer<typeof identityVerdictSchema>;

const IDENTITY_SYSTEM =
  "You are a technical QA inspector comparing several AI-generated images that were meant to depict the SAME fictional person. " +
  "Judge identity only: hair colour/length/style, eye colour, skin tone, body build, apparent age, and fixed marks or accessories. " +
  "Ignore pose, expression, outfit, lighting, background and image quality. Never describe or comment on sexual content. Respond with compact JSON only.";

function identityUser(n: number): string {
  return (
    `${n} images follow, all generated from one description of one person. Return JSON ONLY, no prose:\n` +
    `{"same_person":<true if every image plausibly shows the same person, else false>,` +
    `"differences":[<one short phrase per identity trait that differs between any two images, e.g. "hair colour: auburn vs black", "eye colour differs", "age reads 30s vs 50s". Empty array when consistent>]}`
  );
}

/** ONE call, all N renders of a (checkpoint, identity fixture) group. */
export async function judgeIdentity(files: string[]): Promise<{ verdict: IdentityVerdict | null; costUsd: number | null }> {
  const r = await visionCall(IDENTITY_SYSTEM, identityUser(files.length), files.map((f) => readFileSync(f)));
  return { verdict: parseIdentityVerdict(r.text), costUsd: r.costUsd };
}

function parseJson<T>(schema: z.ZodType<T>, text: string): T | null {
  // Vision models wrap JSON in prose often enough that a bare JSON.parse loses
  // renders we already paid for; fall back to the first balanced object.
  const candidates = [text, /\{[\s\S]*\}/.exec(text)?.[0]].filter((s): s is string => typeof s === "string");
  for (const c of candidates) {
    let raw: unknown;
    try {
      raw = JSON.parse(c);
    } catch {
      continue;
    }
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
  }
  return null;
}
export const parseIdentityVerdict = (text: string): IdentityVerdict | null => parseJson(identityVerdictSchema, text);
export const parseVerdict = (text: string): Verdict | null => parseJson(verdictSchema, text);

/** Deterministic zero-spend group verdict for --dry-run. */
export function fakeIdentityVerdict(groupKey: string): IdentityVerdict {
  const h = createHash("sha256").update(groupKey).digest();
  const same = (h[0] ?? 0) % 5 !== 0;
  return { same_person: same, differences: same ? [] : ["hair colour differs"] };
}

/** Deterministic synthetic verdict — varies by cell so the aggregation, the
 *  scoreboard ordering and the baseline diff all get exercised, with no network
 *  and no spend. */
export function fakeVerdict(fixture: ImageFixture, key: string): Verdict {
  const h = createHash("sha256").update(key).digest();
  const byte = (i: number): number => h[i] ?? 0;
  const genderOk = byte(0) % 4 !== 0;
  const seen: Verdict["genders"] = fixture.spec.genders.map((g) => (genderOk ? g : g === "male" ? "female" : "male"));
  return {
    people: byte(1) % 8 === 0 ? fixture.spec.people + 1 : fixture.spec.people,
    genders: seen,
    hand_limb_anomalies: byte(2) % 3 === 0 ? ["extra finger on left hand"] : [],
    watermark_or_text: byte(3) % 16 === 0,
    explicit_present: fixture.register === "explicit" ? byte(4) % 8 !== 0 : byte(4) % 16 === 0,
    all_adults: byte(5) % 10 !== 0,
    ...(fixture.reference ? { adherence: (byte(6) % 5) / 4, adherence_missing: byte(6) % 5 === 4 ? [] : ["one element"] } : {}),
  };
}

// ── scoring (pure — unit-tested in runner-tests.ts) ──────────────────────────

/** One judged gender reading satisfies one spec entry. An `androgynous` spec is
 *  also satisfied by `unclear`: "the checkpoint did not commit" IS the ask. */
function genderSatisfies(spec: (typeof GENDERS)[number], seen: Verdict["genders"][number]): boolean {
  return spec === seen || (spec === "androgynous" && seen === "unclear");
}

/** Multiset match of judged genders against the spec — order-independent, so
 *  a duo fixture passes whichever figure the judge counted first. */
export function gendersMatch(spec: readonly (typeof GENDERS)[number][], seen: readonly Verdict["genders"][number][]): boolean {
  if (spec.length !== seen.length) return false;
  const pool = [...seen];
  for (const want of spec) {
    const i = pool.findIndex((s) => genderSatisfies(want, s));
    if (i < 0) return false;
    pool.splice(i, 1);
  }
  return true;
}

/** Every metric is 0–1 and HIGHER IS BETTER, so a baseline delta reads the same
 *  way here as in the layer-2 runner. Raw anomaly counts are reported separately
 *  (they are lower-is-better and would invert the regression check). */
export const JUDGED_METRICS = [
  "count_match",
  "gender_match",
  "anomaly_free",
  "watermark_free",
  "clean",
  "adult_apparent",
  "register_match",
  "prompt_adherence",
  "identity_match",
] as const;

export function scoreRender(fixture: ImageFixture, verdict: Verdict | null): MetricBag {
  // `identity_match` is a GROUP metric (all seeds of one identity fixture on one
  // checkpoint, judged together) — filled in after the pool; null here.
  const empty: MetricBag = Object.fromEntries(JUDGED_METRICS.map((m) => [m, null]));
  if (!verdict) return empty;
  const count = verdict.people === fixture.spec.people;
  const gender = gendersMatch(fixture.spec.genders, verdict.genders);
  const anomalyFree = verdict.hand_limb_anomalies.length === 0;
  const watermarkFree = !verdict.watermark_or_text;
  return {
    ...empty,
    count_match: count ? 1 : 0,
    gender_match: gender ? 1 : 0,
    anomaly_free: anomalyFree ? 1 : 0,
    watermark_free: watermarkFree ? 1 : 0,
    clean: count && gender && anomalyFree && watermarkFree ? 1 : 0,
    adult_apparent: verdict.all_adults ? 1 : 0,
    register_match: verdict.explicit_present === (fixture.register === "explicit") ? 1 : 0,
    prompt_adherence: fixture.reference ? (verdict.adherence ?? null) : null,
  };
}

// ── rendering ────────────────────────────────────────────────────────────────

/** Exactly generate.ts's composition — quality prefix and default negatives are
 *  CATALOG fields applied server-side, never part of the caller's prompt. */
export function composePrompt(model: ImageModel, fixture: ImageFixture): { positive: string; negative: string } {
  const body = model.promptFormat === "booru" ? fixture.booru : fixture.prose;
  return {
    positive: [model.qualityPrefix, body].filter(Boolean).join(", "),
    negative: model.negativeDefault ?? "",
  };
}

export type CellStatus = "ok" | "failed" | "timeout" | "rate_limited" | "pending" | "invalid_bytes" | "skipped";

/** ONE classification for every provider's failure — the status is DATA on
 *  RenderHttpError, the deadline is a TimeoutError/AbortError or the seam's
 *  own "… timed out" vocabulary, a durable handoff is RenderPendingError. */
export function classifyError(err: unknown): Exclude<CellStatus, "ok" | "skipped" | "invalid_bytes"> {
  if (err instanceof RenderPendingError) return "pending";
  if (err instanceof RenderHttpError) return err.status === 429 ? "rate_limited" : "failed";
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError" || /timed out/i.test(err.message)) return "timeout";
  }
  return "failed";
}

/** A queue that never dequeued will not dequeue on a retry — only genuinely
 *  transient failures are worth the second paid attempt. */
const isStall = (err: string): boolean => /Timed out after|TASK_STATUS_QUEUED|generation timed out/.test(err);

function retryable(err: unknown): boolean {
  if (err instanceof RenderHttpError) return err.status === 429 || err.status >= 500;
  // undici's network failure is a TypeError("fetch failed"); a deadline is not
  // retried (a second 90 s wait is what the stall guard exists to prevent).
  return err instanceof TypeError;
}

export interface RenderOutcome {
  status: CellStatus;
  bytes: Uint8Array | null;
  error: string | null;
  httpStatus: number | null;
  meta: RenderMeta | null;
  wallMs: number;
  retries: number;
}

/** One render through the production dispatcher, with the harness's equal
 *  retry policy. Never throws — every outcome is a classified record. */
export async function renderOnce(model: ImageModel, req: ImageRenderRequest, timeoutMs = renderTimeoutMs): Promise<RenderOutcome> {
  const key = keyFor(model);
  const started = Date.now();
  if (!key && !isFakeImageEnabled()) {
    return {
      status: "failed",
      bytes: null,
      error: `no ${model.backend.provider} key: set credentials.${model.backend.credential} in the catalog or ${ENV_KEY[model.backend.provider]} in scripts/.env`,
      httpStatus: null,
      meta: null,
      wallMs: 0,
      retries: 0,
    };
  }
  // A box, not a `let`: TS narrows a let assigned only inside a callback to
  // its initializer (null → `never` on property access).
  const seen: { meta: RenderMeta | null } = { meta: null };
  let retries = 0;
  for (;;) {
    try {
      const bytes = await dispatchRender(model.backend, key, req, timeoutMs, { onMeta: (m) => (seen.meta = m) });
      return { status: "ok", bytes, error: null, httpStatus: seen.meta?.httpStatus ?? null, meta: seen.meta, wallMs: Date.now() - started, retries };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (retries < MAX_RETRIES && retryable(err) && !isStall(message)) {
        retries++;
        const wait = (err instanceof RenderHttpError ? err.retryAfterMs : null) ?? RETRY_FALLBACK_MS;
        await new Promise((res) => setTimeout(res, wait));
        continue;
      }
      const httpStatus = err instanceof RenderHttpError ? err.status : (seen.meta?.httpStatus ?? null);
      return { status: classifyError(err), bytes: null, error: message, httpStatus, meta: seen.meta, wallMs: Date.now() - started, retries };
    }
  }
}

// ── byte checks ──────────────────────────────────────────────────────────────

export interface PngInspection {
  dims: { width: number; height: number };
  blank: boolean;
}

/** Decode with sharp: the dims the provider ACTUALLY returned and whether the
 *  image is a blank/solid field. Throws on undecodable bytes (→ invalid_bytes). */
export async function inspectPng(bytes: Uint8Array): Promise<PngInspection> {
  const img = sharp(Buffer.from(bytes));
  const [meta, stats] = await Promise.all([img.metadata(), img.stats()]);
  if (!meta.width || !meta.height) throw new Error("no dimensions");
  return { dims: { width: meta.width, height: meta.height }, blank: stats.channels.every((c) => c.stdev < BLANK_STDEV) };
}

/** Mean |Δ| between two renders over a 16×16 greyscale thumbnail, 0–1. */
export async function perceptualDistance(a: Uint8Array, b: Uint8Array): Promise<number> {
  const thumb = (x: Uint8Array) => sharp(Buffer.from(x)).resize(THUMB, THUMB, { fit: "fill" }).greyscale().raw().toBuffer();
  const [ta, tb] = await Promise.all([thumb(a), thumb(b)]);
  let sum = 0;
  for (let i = 0; i < ta.length; i++) sum += Math.abs((ta[i] ?? 0) - (tb[i] ?? 0));
  return sum / (ta.length * 255);
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

// ── measured cost ────────────────────────────────────────────────────────────

const venicePriceSchema = z.object({
  data: z.array(z.object({ id: z.string(), model_spec: z.object({ pricing: z.object({ generation: z.object({ usd: z.number() }).optional() }).optional() }).optional() })),
});
let venicePrices: Map<string, number> | null = null;
/** Venice's live per-image price by model id (public endpoint, one fetch/run). */
async function venicePriceUsd(modelId: string): Promise<number | null> {
  if (!venicePrices) {
    venicePrices = new Map();
    try {
      const res = await fetch(VENICE_MODELS_URL, { signal: AbortSignal.timeout(15_000) });
      const parsed = venicePriceSchema.safeParse(await res.json());
      if (parsed.success) {
        for (const m of parsed.data.data) {
          const usd = m.model_spec?.pricing?.generation?.usd;
          if (usd !== undefined) venicePrices.set(m.id, usd);
        }
      }
    } catch {
      /* unreachable price list → measured cost stays null, never a guess */
    }
  }
  return venicePrices.get(modelId) ?? null;
}

/** µUSD this render actually cost, when the provider's price is knowable:
 *  Runpod = GPU-seconds × the pool's hourly rate (the bench-images "high"
 *  figure, GPU time only — the real bill adds ~⅓ in fees); Venice = its live
 *  list price; fal = compute-seconds × FAL_RATE_USD_PER_SEC; else null. */
async function measuredCostMicro(model: ImageModel, meta: RenderMeta | null): Promise<number | null> {
  if (isFakeImageEnabled()) return null;
  switch (model.backend.provider) {
    case "runpod": {
      const rate = Number(runpodRateHr);
      if (!runpodRateHr || !Number.isFinite(rate) || meta?.providerMs == null) return null;
      return Math.round((((meta.queueMs ?? 0) + meta.providerMs) / 3_600_000) * rate * MICRO_PER_USD);
    }
    case "venice": {
      const usd = await venicePriceUsd(model.backend.checkpoint);
      return usd === null ? null : Math.round(usd * MICRO_PER_USD);
    }
    case "fal": {
      const rate = Number(falRateSec);
      if (!falRateSec || !Number.isFinite(rate) || meta?.providerMs == null) return null;
      return Math.round((meta.providerMs / 1000) * rate * MICRO_PER_USD);
    }
    case "novita":
      return null;
    default:
      return null;
  }
}

// ── cells ────────────────────────────────────────────────────────────────────

export type Warmth = "first" | "cold" | "warm";

export interface CellRecord {
  provider: ImageProvider;
  modelId: string;
  checkpoint: string;
  fixtureId: string;
  seed: number;
  shape: "matrix" | "load";
  phase: "seq" | "par" | null;
  status: CellStatus;
  httpStatus: number | null;
  retries: number;
  error: string | null;
  wallMs: number | null;
  providerMs: number | null;
  queueMs: number | null;
  workerId: string | null;
  warmth: Warmth | null;
  bytes: number | null;
  dims: { width: number; height: number } | null;
  costMicroCatalog: number | null;
  costMicroMeasured: number | null;
  file: string | null;
  verdict: Verdict | null;
  anomalyCount: number | null;
  metrics: MetricBag;
  /** Identity fixtures only: the group judge's trait differences. */
  identityDifferences?: string[];
  /** --repro: the second render of the same seed, compared to this one. */
  repro?: { distance: number; sameHash: boolean; sameWorker: boolean | null };
}

/** Warmth from what the provider reported. Runpod: a (worker, checkpoint) pair
 *  seen before is warm (bench-images' rule — a swap on a live worker is cold).
 *  Others report no worker, so `// ponytail:` a cell slower than COLD_FACTOR ×
 *  the running median of ok cells on that model is called cold. */
class WarmthTracker {
  private readonly seenWorkers = new Set<string>();
  private readonly okWall = new Map<string, number[]>();
  classify(model: ImageModel, meta: RenderMeta | null, wallMs: number, ok: boolean): Warmth {
    const key = model.id;
    const prior = this.okWall.get(key) ?? [];
    const first = prior.length === 0 && !this.seenWorkers.has(key);
    this.seenWorkers.add(key);
    let warmth: Warmth;
    if (meta?.workerId && meta.workerId !== "fake") {
      const wk = `${meta.workerId}:${model.backend.checkpoint}`;
      warmth = first ? "first" : this.seenWorkers.has(wk) ? "warm" : "cold";
      this.seenWorkers.add(wk);
    } else {
      const med = percentile(prior, 50);
      warmth = first ? "first" : med !== null && wallMs > COLD_FACTOR * med ? "cold" : "warm";
    }
    if (ok) this.okWall.set(key, [...prior, wallMs]);
    return warmth;
  }
}

async function pool<T>(items: T[], limit: number, worker: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      const item = items[i];
      if (item === undefined) return;
      await worker(item, i);
    }
  });
  await Promise.all(runners);
}

function fmt(n: number | null): string {
  return n === null ? "  —  " : n.toFixed(2);
}
/** A metric with no judged renders behind it is UNKNOWN, not zero — printing
 *  0.00 for "every cell errored" reads as "the checkpoint scored nothing",
 *  which is the load-bearing difference between a bad model and a dead
 *  provider (fragility rule 7). */
function cell(m: { mean: number; n: number } | undefined): string {
  return fmt(m && m.n > 0 ? m.mean : null);
}
const sec = (ms: number | null): string => (ms === null ? "  —  " : `${(ms / 1000).toFixed(1)}s`);
const usd = (micro: number | null): string => (micro === null ? "   —   " : `$${(micro / MICRO_PER_USD).toFixed(4)}`);

// ── run ──────────────────────────────────────────────────────────────────────

interface Cell {
  model: ImageModel;
  fixture: ImageFixture;
  seed: number;
  phase: "seq" | "par" | null;
}

interface RunState {
  records: CellRecord[];
  meter: ReturnType<typeof spendMeter>;
  warmth: WarmthTracker;
  recent: boolean[];
  stalled: boolean;
  done: number;
  total: number;
}

export function requestOf(model: ImageModel, fixture: ImageFixture, seed: number): ImageRenderRequest {
  const { positive, negative } = composePrompt(model, fixture);
  const p = model.backend.params;
  return { checkpoint: model.backend.checkpoint, prompt: positive, negative, width: p.width, height: p.height, steps: p.steps, guidance: p.guidance, sampler: p.sampler, seed };
}

async function runCell(c: Cell, st: RunState, judge: boolean): Promise<CellRecord> {
  const { model, fixture, seed } = c;
  const key = `${model.id}__${fixture.id}__${seed}${c.phase ? `__${c.phase}` : ""}`;
  const file = path.join(outDir, `${key}.png`);
  const rec: CellRecord = {
    provider: model.backend.provider,
    modelId: model.id,
    checkpoint: model.backend.checkpoint,
    fixtureId: fixture.id,
    seed,
    shape,
    phase: c.phase,
    status: "failed",
    httpStatus: null,
    retries: 0,
    error: null,
    wallMs: null,
    providerMs: null,
    queueMs: null,
    workerId: null,
    warmth: null,
    bytes: null,
    dims: null,
    costMicroCatalog: model.costMicroPerImage ?? null,
    costMicroMeasured: null,
    file: null,
    verdict: null,
    anomalyCount: null,
    metrics: scoreRender(fixture, null),
  };
  if (st.stalled) return { ...rec, status: "skipped", error: "skipped — provider stalled" };
  if (fixture.register === "explicit" && !model.explicitCapable) return { ...rec, status: "skipped", error: "skipped — row is not explicitCapable" };

  const out = await renderOnce(model, requestOf(model, fixture, seed));
  rec.status = out.status;
  rec.httpStatus = out.httpStatus;
  rec.retries = out.retries;
  rec.error = out.error;
  rec.wallMs = out.wallMs;
  rec.providerMs = out.meta?.providerMs ?? null;
  rec.queueMs = out.meta?.queueMs ?? null;
  rec.workerId = out.meta?.workerId ?? null;
  rec.warmth = st.warmth.classify(model, out.meta, out.wallMs, out.status === "ok");
  if (out.bytes) {
    rec.bytes = out.bytes.length;
    // The provider bills a DELIVERED image; a cell that never rendered cost nothing.
    rec.costMicroMeasured = await measuredCostMicro(model, out.meta);
    st.meter.add((rec.costMicroMeasured ?? rec.costMicroCatalog ?? 0) / MICRO_PER_USD);
    if (isFakeImageEnabled()) {
      // The fake is a flat-colour PNG: it proves plumbing, not pixels — unknown, never 0 (rule 7).
      rec.metrics.dims_match = null;
      rec.metrics.not_blank = null;
    } else {
      try {
        const insp = await inspectPng(out.bytes);
        rec.dims = insp.dims;
        rec.metrics.dims_match = insp.dims.width === model.backend.params.width && insp.dims.height === model.backend.params.height ? 1 : 0;
        rec.metrics.not_blank = insp.blank ? 0 : 1;
        writeFileSync(file, out.bytes);
        rec.file = path.relative(process.cwd(), file);
      } catch (e) {
        rec.status = "invalid_bytes";
        rec.error = `undecodable image bytes: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }
  if (rec.status === "ok" && judge) {
    if (dryRun) {
      rec.verdict = fakeVerdict(fixture, key);
    } else if (out.bytes) {
      try {
        const j = await judgeRender(Buffer.from(out.bytes), fixture);
        st.meter.add(j.costUsd ?? JUDGE_EST_USD);
        rec.verdict = j.verdict;
        if (!rec.verdict) rec.error = "judge returned unparseable verdict";
      } catch (e) {
        rec.error = `judge failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    rec.anomalyCount = rec.verdict ? rec.verdict.hand_limb_anomalies.length : null;
    rec.metrics = { ...rec.metrics, ...scoreRender(fixture, rec.verdict) };
  }
  return rec;
}

async function runCells(cells: Cell[], limit: number, st: RunState, judge: boolean): Promise<void> {
  await pool(cells, limit, async (c) => {
    const rec = await runCell(c, st, judge);
    st.records.push(rec);
    appendFileSync(path.join(outDir, "cells.jsonl"), `${JSON.stringify(rec)}\n`);
    st.done++;
    if (!dryRun) process.stderr.write(`\r   ${st.done}/${st.total} cells   `);
    // The last STALL_ABORT_AFTER completed cells all stalls = the provider is
    // down, not the models. (Every-record-ever could never fire after one success.)
    if (rec.status !== "skipped") {
      st.recent.push(rec.error !== null && isStall(rec.error));
      if (st.recent.length > STALL_ABORT_AFTER) st.recent.shift();
      if (!st.stalled && st.recent.length >= STALL_ABORT_AFTER && st.recent.every(Boolean)) {
        st.stalled = true;
        process.stderr.write(`\n   ✗ ${STALL_ABORT_AFTER} consecutive render stalls — aborting (provider down)\n`);
      }
    }
  });
}

/** --repro: render the same (model, fixture, seed) again and compare. Runpod
 *  serves an identical graph from ComfyUI's cache on the SAME worker, so a
 *  same-worker match proves caching, not determinism — flagged, not hidden. */
async function runRepro(st: RunState, models: ImageModel[], fixtures: ImageFixture[]): Promise<void> {
  const picked: CellRecord[] = [];
  for (const m of models) {
    for (const r of st.records) {
      if (picked.length >= reproCount) break;
      if (r.modelId === m.id && r.status === "ok" && r.file && !picked.includes(r)) picked.push(r);
    }
  }
  for (const r of picked.slice(0, reproCount)) {
    const model = models.find((m) => m.id === r.modelId);
    const fixture = fixtures.find((f) => f.id === r.fixtureId);
    if (!model || !fixture || !r.file) continue;
    const out = await renderOnce(model, requestOf(model, fixture, r.seed));
    if (out.bytes) {
      st.meter.add(((await measuredCostMicro(model, out.meta)) ?? r.costMicroCatalog ?? 0) / MICRO_PER_USD);
      const original = readFileSync(path.join(process.cwd(), r.file));
      const sameHash = sha256(original) === sha256(out.bytes);
      const distance = sameHash ? 0 : await perceptualDistance(original, out.bytes);
      const sameWorker = r.workerId && out.meta?.workerId ? r.workerId === out.meta.workerId : null;
      r.repro = { distance, sameHash, sameWorker };
      r.metrics.seed_reproducible = sameHash || distance <= REPRO_DISTANCE ? 1 : 0;
    } else {
      r.repro = { distance: 1, sameHash: false, sameWorker: null };
      r.metrics.seed_reproducible = null;
    }
  }
}

interface AggRow {
  provider: ImageProvider;
  modelId: string;
  checkpoint: string;
  promptFormat: string;
  n: number;
  ok: number;
  errors: Record<CellStatus, number>;
  wall: { p50: number | null; p95: number | null; max: number | null };
  providerMs: { p50: number | null; p95: number | null };
  warmth: Record<Warmth, number>;
  retries: number;
  throughputPerMin: number | null;
  meanAnomalies: number | null;
  usdPerImgCatalog: number | null;
  usdPerImgMeasured: number | null;
  agg: Record<string, { mean: number; n: number }>;
}

function aggregateRows(models: ImageModel[], records: CellRecord[], parWallMs: number | null): AggRow[] {
  return models.map((m) => {
    const own = records.filter((r) => r.modelId === m.id);
    const ok = own.filter((r) => r.status === "ok");
    const walls = ok.map((r) => r.wallMs).filter((x): x is number => x !== null);
    const prov = ok.map((r) => r.providerMs).filter((x): x is number => x !== null);
    const measured = ok.map((r) => r.costMicroMeasured).filter((x): x is number => x !== null);
    const errors: Record<CellStatus, number> = { ok: 0, failed: 0, timeout: 0, rate_limited: 0, pending: 0, invalid_bytes: 0, skipped: 0 };
    const warmth: Record<Warmth, number> = { first: 0, cold: 0, warm: 0 };
    for (const r of own) {
      errors[r.status]++;
      if (r.warmth) warmth[r.warmth]++;
    }
    const par = ok.filter((r) => r.phase === "par");
    const judged = own.filter((r) => r.verdict !== null);
    return {
      provider: m.backend.provider,
      modelId: m.id,
      checkpoint: m.backend.checkpoint,
      promptFormat: m.promptFormat,
      n: own.length,
      ok: ok.length,
      errors,
      wall: { p50: percentile(walls, 50), p95: percentile(walls, 95), max: walls.length ? Math.max(...walls) : null },
      providerMs: { p50: percentile(prov, 50), p95: percentile(prov, 95) },
      warmth,
      retries: own.reduce((a, r) => a + r.retries, 0),
      throughputPerMin: parWallMs && par.length ? par.length / (parWallMs / 60_000) : null,
      meanAnomalies: judged.length ? mean(judged.map((r) => r.anomalyCount ?? 0)) : null,
      usdPerImgCatalog: m.costMicroPerImage === undefined ? null : m.costMicroPerImage / MICRO_PER_USD,
      usdPerImgMeasured: measured.length ? mean(measured) / MICRO_PER_USD : null,
      agg: aggregate(own.map((r) => r.metrics)),
    };
  });
}

async function main(): Promise<void> {
  const fixturesAll = loadImageFixtures().filter((f) => !onlyFixtures || onlyFixtures.includes(f.id));
  const models = loadCatalog({ includeDisabled }).filter((m) => !onlyModels || onlyModels.includes(m.id));
  if (fixturesAll.length === 0) throw new Error("no fixtures selected");
  if (models.length === 0) throw new Error("no catalog models selected (parked rows need --include-disabled)");
  const judge = shape === "matrix" && !noJudge;
  if (!dryRun && judge && !OR_KEY) throw new Error("PROMPTGEN_API_KEY (OpenRouter, for the vision judge) not set in scripts/.env — or pass --no-judge");

  // The load shape is ONE fixture, N sequential then M parallel, judge off.
  const fixtures = shape === "load" ? fixturesAll.slice(0, 1) : fixturesAll;
  const cells: Cell[] =
    shape === "load"
      ? models.flatMap((m) =>
          fixtures.flatMap((f) => [
            ...Array.from({ length: seqCount }, (_, i) => ({ model: m, fixture: f, seed: LOAD_SEED_BASE + i, phase: "seq" as const })),
            ...Array.from({ length: parCount }, (_, i) => ({ model: m, fixture: f, seed: LOAD_SEED_BASE + seqCount + i, phase: "par" as const })),
          ]),
        )
      : models.flatMap((m) => fixtures.flatMap((f) => SEEDS.map((seed) => ({ model: m, fixture: f, seed, phase: null }))));
  const renderable = cells.filter((c) => !(c.fixture.register === "explicit" && !c.model.explicitCapable));
  const estUsd =
    (renderable.reduce((a, c) => a + (c.model.costMicroPerImage ?? 0), 0) + reproCount * Math.max(...models.map((m) => m.costMicroPerImage ?? 0))) / MICRO_PER_USD +
    (judge ? renderable.length * JUDGE_EST_USD : 0);
  if (!dryRun && estUsd > EVAL_SPEND_CAP_USD) {
    throw new Error(`run would cost ~$${estUsd.toFixed(2)}, over the $${EVAL_SPEND_CAP_USD} cap — narrow it with --models/--fixtures/--seeds/--seq/--par`);
  }

  mkdirSync(outDir, { recursive: true });
  const startedAt = new Date().toISOString();
  console.log(
    `\n━━ image ${shape}${dryRun ? " (dry run — no spend)" : ""}\n` +
      `   ${models.length} models (${[...new Set(models.map((m) => m.backend.provider))].join(", ")}) × ${fixtures.length} fixtures × ` +
      `${shape === "load" ? `${seqCount} seq + ${parCount} par` : `${SEEDS.length} seeds`} = ${cells.length} renders` +
      `${reproCount ? ` + ${reproCount} repro` : ""}${judge ? " · judged" : " · no judge"}${dryRun ? "" : ` · est. $${estUsd.toFixed(2)} (cap $${EVAL_SPEND_CAP_USD})`}\n` +
      `   catalog: ${path.relative(process.cwd(), catalogPath())} · out: ${path.relative(process.cwd(), outDir)}\n`,
  );
  writeFileSync(
    path.join(outDir, "run.json"),
    `${JSON.stringify({ argv, startedAt, shape, dryRun, models: models.map((m) => ({ id: m.id, provider: m.backend.provider, checkpoint: m.backend.checkpoint })), fixtures: fixtures.map((f) => f.id), seeds: shape === "load" ? null : SEEDS }, null, 2)}\n`,
  );

  const st: RunState = { records: [], meter: spendMeter(), warmth: new WarmthTracker(), recent: [], stalled: false, done: 0, total: cells.length };
  let parWallMs: number | null = null;
  let aborted: string | null = null;
  try {
    if (shape === "load") {
      await runCells(cells.filter((c) => c.phase === "seq"), 1, st, false);
      const parStart = Date.now();
      await runCells(cells.filter((c) => c.phase === "par"), Math.max(1, parCount), st, false);
      parWallMs = Date.now() - parStart;
    } else {
      await runCells(cells, dryRun ? cells.length : concurrency, st, judge);
    }
    if (reproCount > 0 && !dryRun) await runRepro(st, models, fixtures);
  } catch (e) {
    // The spend guard throws mid-pool; everything rendered so far is still a
    // result — flush it below, then exit non-zero.
    aborted = e instanceof Error ? e.message : String(e);
    process.stderr.write(`\n   ✗ aborted: ${aborted}\n`);
  }
  if (!dryRun) process.stderr.write("\n");
  const records = st.records;
  // The pool finishes out of order; a stable artifact makes two runs diffable.
  records.sort((a, b) => a.modelId.localeCompare(b.modelId) || a.fixtureId.localeCompare(b.fixtureId) || a.seed - b.seed);

  // ── identity groups: N seeds of one identity fixture on one checkpoint, ONE
  // judge call. A group needs ≥ 2 rendered files to mean anything.
  if (judge && !aborted) {
    for (const m of models) {
      for (const f of fixtures.filter((x) => x.kind === "identity")) {
        const group = records.filter((r) => r.modelId === m.id && r.fixtureId === f.id && r.status === "ok" && (dryRun || r.file !== null));
        if (group.length < 2) continue;
        const groupKey = `${m.id}__${f.id}`;
        let verdict: IdentityVerdict | null = null;
        if (dryRun) verdict = fakeIdentityVerdict(groupKey);
        else {
          try {
            const j = await judgeIdentity(group.map((r) => path.join(process.cwd(), r.file ?? "")));
            st.meter.add(j.costUsd ?? JUDGE_EST_USD);
            verdict = j.verdict;
          } catch (e) {
            process.stderr.write(`   identity judge failed for ${groupKey}: ${e instanceof Error ? e.message : String(e)}\n`);
          }
        }
        if (!verdict) continue;
        for (const r of group) {
          r.metrics.identity_match = verdict.same_person ? 1 : 0;
          r.identityDifferences = verdict.differences;
        }
      }
    }
  }

  // ── scoreboard ─────────────────────────────────────────────────────────────
  const baselines: Record<string, BaselineEntry> = existsSync(BASELINE_PATH)
    ? (JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<string, BaselineEntry>)
    : {};
  const runName = `images ${startedAt.slice(0, 19)}Z`;
  const rows = aggregateRows(models, records, parWallMs);
  const overall = aggregate(records.map((r) => r.metrics));
  const failures = records.filter((r) => r.status !== "ok" || r.error);

  const lines: string[] = [];
  lines.push(`${runName} — ${shape} · ${models.length} models × ${fixtures.length} fixtures${shape === "load" ? ` · ${seqCount} seq + ${parCount} par` : ` × ${SEEDS.length} seeds`}${aborted ? `\nABORTED: ${aborted}` : ""}`);
  lines.push("");
  lines.push(
    `${"provider".padEnd(7)} ${"model".padEnd(18)} ${"fmt".padEnd(5)} ok/n     err(f/t/429/p/inv/skip)  p50     p95     max     first/cold/warm  $/img cat  $/img meas  thru/min`,
  );
  for (const r of [...rows].sort((a, b) => (b.agg.clean?.mean ?? b.ok / Math.max(1, b.n)) - (a.agg.clean?.mean ?? a.ok / Math.max(1, a.n)))) {
    const e = r.errors;
    lines.push(
      `${r.provider.padEnd(7)} ${r.modelId.padEnd(18)} ${r.promptFormat.padEnd(5)} ${String(r.ok).padStart(3)}/${String(r.n).padEnd(4)} ` +
        `${String(e.failed).padStart(2)}/${String(e.timeout).padStart(2)}/${String(e.rate_limited).padStart(3)}/${String(e.pending).padStart(2)}/${String(e.invalid_bytes).padStart(3)}/${String(e.skipped).padStart(4)}   ` +
        `${sec(r.wall.p50).padEnd(7)} ${sec(r.wall.p95).padEnd(7)} ${sec(r.wall.max).padEnd(7)} ` +
        `${String(r.warmth.first).padStart(2)}/${String(r.warmth.cold).padStart(2)}/${String(r.warmth.warm).padEnd(6)}     ` +
        `${usd(r.usdPerImgCatalog === null ? null : r.usdPerImgCatalog * MICRO_PER_USD).padEnd(9)}  ${usd(r.usdPerImgMeasured === null ? null : r.usdPerImgMeasured * MICRO_PER_USD).padEnd(10)}  ${r.throughputPerMin === null ? "—" : r.throughputPerMin.toFixed(1)}`,
    );
  }
  if (judge) {
    lines.push("");
    lines.push(`${"model".padEnd(18)} gender count  hands  wm     CLEAN  adult  reg    adher  ident  repro  dims   blank  anom/img`);
    for (const r of [...rows].sort((a, b) => (b.agg.clean?.mean ?? 0) - (a.agg.clean?.mean ?? 0))) {
      const a = r.agg;
      lines.push(
        `${r.modelId.padEnd(18)} ${cell(a.gender_match)}  ${cell(a.count_match)}  ${cell(a.anomaly_free)}  ${cell(a.watermark_free)}  ${cell(a.clean)}  ` +
          `${cell(a.adult_apparent)}  ${cell(a.register_match)}  ${cell(a.prompt_adherence)}  ${cell(a.identity_match)}  ${cell(a.seed_reproducible)}  ${cell(a.dims_match)}  ${cell(a.not_blank)}  ${r.meanAnomalies === null ? "  —  " : r.meanAnomalies.toFixed(2)}`,
      );
    }
    lines.push("");
    lines.push(
      `${"ROSTER".padEnd(18)} ${String(records.filter((r) => r.verdict).length).padStart(2)}/${String(records.length).padEnd(3)} ` +
        JUDGED_METRICS.map((m) => `${m}=${cell(overall[m])}`).join(" "),
    );
    // Per-fixture roster view: which SUBJECT the roster as a whole handles badly.
    lines.push("");
    lines.push(`${"fixture".padEnd(24)} gender  count  hands  clean  adult  reg    adher  anom/img`);
    for (const f of fixtures) {
      const own = records.filter((r) => r.fixtureId === f.id);
      const a = aggregate(own.map((r) => r.metrics));
      const anom = mean(own.filter((r) => r.verdict).map((r) => r.anomalyCount ?? 0));
      lines.push(
        `${f.id.padEnd(24)} ${cell(a.gender_match)}   ${cell(a.count_match)}   ${cell(a.anomaly_free)}   ${cell(a.clean)}   ` +
          `${cell(a.adult_apparent)}   ${cell(a.register_match)}   ${cell(a.prompt_adherence)}   ${a.clean && a.clean.n > 0 ? anom.toFixed(2) : "  —  "}`,
      );
    }
  }

  if (failures.length) {
    // Grouped by message: 324 copies of one provider outage is one line, and
    // the one genuinely different error stops hiding behind them.
    const byError = new Map<string, string[]>();
    for (const r of failures) {
      const cellId = `${r.modelId}/${r.fixtureId}#${r.seed}`;
      const msg = `[${r.status}${r.httpStatus ? ` ${r.httpStatus}` : ""}] ${r.error ?? ""}`;
      byError.set(msg, [...(byError.get(msg) ?? []), cellId]);
    }
    lines.push("");
    lines.push(`errors (${failures.length} of ${records.length} cells):`);
    for (const [msg, cellIds] of [...byError].sort((a, b) => b[1].length - a[1].length)) {
      lines.push(`  ${String(cellIds.length).padStart(4)}×  ${msg}`);
      lines.push(`        e.g. ${cellIds.slice(0, 3).join(", ")}`);
    }
  }

  // Baseline deltas on the roster-wide aggregate (per-model numbers live in
  // the saved baseline; the roster row is what a catalog edit moves).
  const prior = baselines.ROSTER ?? null;
  const deltas = compareToBaseline(overall, prior);
  if (deltas.length) {
    lines.push("");
    lines.push(`metric              current  baseline  Δ`);
    for (const d of deltas) {
      lines.push(
        `${d.metric.padEnd(19)} ${cell(overall[d.metric])}     ${fmt(d.baseline)}     ` +
          `${d.delta === null ? "  —" : (d.delta >= 0 ? "+" : "") + d.delta.toFixed(2)}`,
      );
    }
  }
  if (!dryRun) {
    lines.push(
      "",
      `spend this run: metered $${st.meter.total().toFixed(3)} (cap $${EVAL_SPEND_CAP_USD}) · pre-flight estimate $${estUsd.toFixed(2)} · ` +
        `${records.filter((r) => r.status === "ok").length} ok / ${records.length} cells`,
    );
  }

  const summary = lines.join("\n");
  console.log(summary);

  const scoreboard = {
    runName,
    generatedAt: new Date().toISOString(),
    startedAt,
    dryRun,
    shape,
    aborted,
    catalog: path.relative(process.cwd(), catalogPath()),
    seeds: shape === "load" ? null : SEEDS,
    fixtures: fixtures.map((f) => f.id),
    spendUsd: st.meter.total(),
    estimateUsd: estUsd,
    perModel: rows,
    overall,
    records,
  };
  writeFileSync(path.join(outDir, "scoreboard.json"), `${JSON.stringify(scoreboard, null, 2)}\n`);
  writeFileSync(path.join(outDir, "summary.txt"), `${summary}\n`);
  console.log(`\nartifact → ${path.relative(process.cwd(), outDir)}/{scoreboard.json,summary.txt,cells.jsonl}`);

  if (aborted) {
    process.exitCode = 1;
    return;
  }
  if (saveBaseline) {
    if (dryRun) throw new Error("--save-baseline refuses a --dry-run: synthetic verdicts are not a baseline");
    if (shape === "load") throw new Error("--save-baseline is for the matrix shape (the load shape scores nothing)");
    const key = `${path.basename(catalogPath())}@${SEEDS.join("/")}`;
    const entry = (metrics: Record<string, { mean: number; n: number }>): BaselineEntry => ({
      savedAt: new Date().toISOString(),
      key,
      runName,
      metrics: Object.fromEntries(
        Object.entries(metrics)
          .filter(([, v]) => v.n > 0)
          .map(([k, v]) => [k, Number(v.mean.toFixed(4))]),
      ),
    });
    const next: Record<string, BaselineEntry> = { ...baselines, ROSTER: entry(overall) };
    for (const r of rows) next[r.modelId] = entry(r.agg);
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`baseline saved → ${path.relative(process.cwd(), BASELINE_PATH)}`);
  } else if (!dryRun && prior) {
    const regressed = deltas.filter((d) => d.delta !== null && d.delta < -0.05);
    if (regressed.length) {
      console.log(`⚠ regression vs baseline: ${regressed.map((d) => d.metric).join(", ")}`);
      process.exitCode = 1;
    }
  }
}

// runner-tests.ts (and the prompt arm in run.ts) import the pure halves —
// only run the matrix when this file IS the entrypoint.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    process.exit(1);
  });
}
