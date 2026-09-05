// The §5 layer-3 image eval matrix. PAID (Novita renders + one OpenRouter
// vision judge per render), on demand — the number an image-catalog change
// (checkpoint swap, negative-prompt edit, quality-prefix edit) must not regress.
//
//   npm run eval:images -- [--dry-run] [--save-baseline]
//        [--models realistic,anime] [--fixtures duo-mixed] [--seeds 3]
//        [--catalog data/image-models.yaml] [--concurrency 4] [--out <dir>]
//
// Matrix = every ENABLED catalog checkpoint × a checked-in fixture prompt set
// (male / female / androgynous subjects, hands-visible poses, group-adjacent
// phrasing) × a FIXED seed set. Two fixture KINDS: "anatomy" (the original
// per-image defect review) and "identity" (2026-09-06, visual consistency): a
// pinned VisualIdentity + a neutral scene, rendered through the SAME renderer
// production uses (src/lib/images/visual-identity.ts), whose N seeds are then
// judged TOGETHER — `identity_match` = does the same person appear in every
// render. That is the number a renderer/template change must not regress. Each render goes out exactly as production
// composes it (`generate.ts`: qualityPrefix + prompt / negativeDefault, catalog
// render params) so the score measures the CATALOG, not this script.
//
// Rendering reuses scripts/novita-image.mjs (submit/poll/download/timeouts) and
// judging reuses image-director.mjs's already-wired qwen2.5-vl vision critic —
// both configured from scripts/.env (NOVITA_API_KEY, PROMPTGEN_API_KEY).
//
// --dry-run = no network at all: deterministic synthetic verdicts so CI can
// exercise fixtures → matrix → scoring → scoreboard → artifact spend-free
// (scripts/evals/runner-tests.ts drives it).

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { z } from "zod";
import {
  composeImagePrompt,
  renderVisualIdentity,
  visualIdentitySchema,
} from "../../src/lib/images/visual-identity.ts";
// The catalog row schema is imported, never re-typed: a new field or a changed
// param shape must reach this runner as a compile error (fragility rule 3/11).
import { imageModelSchema, type ImageModel, type RunpodBackend } from "../../src/lib/images/image-catalog.ts";
import { runpodRender } from "../../src/lib/images/providers/runpod.ts";
import { loadEnvFile } from "../test-support.ts";
import { aggregate, compareToBaseline, mean, type BaselineEntry, type MetricBag } from "./scoring.ts";

loadEnvFile("scripts/.env");

const SCRIPTS_DIR = path.join(process.cwd(), "scripts");
const NOVITA = path.join(SCRIPTS_DIR, "novita-image.mjs");
const FIXTURE_DIR = path.join(SCRIPTS_DIR, "evals", "fixtures", "images");
const BASELINE_PATH = path.join(SCRIPTS_DIR, "evals", "image-baseline.json");
/** `renders/` is already gitignored (the image-director convention). */
const DEFAULT_OUT_ROOT = path.join(process.cwd(), "renders", "image-eval");

const VISION_MODEL = process.env.DIRECTOR_VISION_MODEL ?? "qwen/qwen2.5-vl-72b-instruct";
const OR_BASE = process.env.PROMPTGEN_BASE_URL ?? "https://openrouter.ai/api/v1";
const OR_KEY = process.env.PROMPTGEN_API_KEY ?? "";
const JUDGE_TIMEOUT_MS = 120_000;
/** A paid matrix is ~$2; anything an order of magnitude past that is a bug. */
const SPEND_CEILING_USD = 10;
/** How many consecutive render failures mean "the provider is down, stop" —
 *  Novita's async queue has stalled account-wide before (session 1, 2026-08-27),
 *  and a 300-cell matrix walking into that burns hours to learn nothing. */
const STALL_ABORT_AFTER = 6;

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
const dryRun = argv.includes("--dry-run");
const saveBaseline = argv.includes("--save-baseline");
const onlyModels = listFlag("--models");
const onlyFixtures = listFlag("--fixtures");
const seedCount = Math.max(1, Number(flagValue("--seeds") ?? 3) || 3);
const concurrency = Math.max(1, Number(flagValue("--concurrency") ?? 4) || 4);
const catalogArg = flagValue("--catalog");
const renderTimeoutMs = Math.max(10, Number(flagValue("--render-timeout") ?? 120) || 120) * 1000;
const outDir =
  flagValue("--out") ?? path.join(DEFAULT_OUT_ROOT, new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));

/** Fixed seeds: the whole point of the matrix is that two runs are comparable. */
const SEEDS = [101, 202, 303, 404, 505, 606].slice(0, seedCount);

// ── fixtures ─────────────────────────────────────────────────────────────────

const GENDERS = ["male", "female", "androgynous"] as const;
const specSchema = z.object({
  people: z.number().int().positive(),
  genders: z.array(z.enum(GENDERS)).min(1),
});
/** The original per-image defect fixture. */
const anatomyFixtureSchema = z
  .object({
    kind: z.literal("anatomy").default("anatomy"),
    id: z.string().min(1),
    note: z.string().default(""),
    spec: specSchema,
    /** Booru-tag form, for `promptFormat: "booru"` rows. */
    booru: z.string().min(1),
    /** Natural-language form, for `promptFormat: "prose"` rows. */
    prose: z.string().min(1),
  })
  .refine((f) => f.spec.genders.length === f.spec.people, {
    message: "spec.genders must have one entry per expected person",
  });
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

/** One internal shape for both kinds — every downstream step (compose, judge,
 *  score) reads `spec`/`booru`/`prose`; identity cells additionally join the
 *  group judge. */
export interface ImageFixture {
  kind: "anatomy" | "identity";
  id: string;
  note: string;
  spec: z.infer<typeof specSchema>;
  booru: string;
  prose: string;
}

/** `subjectTag`'s gender reading, for the per-image judge's spec. */
function genderOf(pronouns: string): (typeof GENDERS)[number] {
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
  if (raw.kind === "anatomy") return raw;
  const line = (format: "booru" | "prose") =>
    composeImagePrompt(renderVisualIdentity(raw.visual, raw.pronouns, format, { outfit: true }), raw.scene[format], format);
  return {
    kind: "identity",
    id: raw.id,
    note: raw.note,
    spec: { people: 1, genders: [genderOf(raw.pronouns)] },
    booru: line("booru"),
    prose: line("prose"),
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

/** The real seed file is gitignored (it holds the Novita key); the tracked
 *  example carries the same roster, which is all a --dry-run needs. */
function catalogPath(): string {
  if (catalogArg) return catalogArg;
  const real = path.join(process.cwd(), "data", "image-models.yaml");
  return existsSync(real) ? real : path.join(process.cwd(), "data", "image-models.example.yaml");
}

/** The catalog's credential map (runpod rows render in-process, so the key
 *  comes from the same YAML the rows do). Filled by loadCatalog. */
let catalogCredentials: Record<string, string> = {};

function loadCatalog(): ImageModel[] {
  const file = catalogPath();
  const doc = yaml.load(readFileSync(file, "utf8"));
  const parsed = z
    .object({ credentials: z.record(z.string(), z.string()).default({}), catalog: z.array(imageModelSchema) })
    .safeParse(doc);
  if (!parsed.success) throw new Error(`${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  catalogCredentials = parsed.data.credentials;
  return parsed.data.catalog.filter((m) => m.enabled);
}

// ── judging ──────────────────────────────────────────────────────────────────

const verdictSchema = z.object({
  people: z.number().int().nonnegative(),
  genders: z.array(z.enum([...GENDERS, "unclear"])),
  hand_limb_anomalies: z.array(z.string()),
  watermark_or_text: z.boolean(),
});
type Verdict = z.infer<typeof verdictSchema>;

const JUDGE_SYSTEM =
  "You are a technical QA inspector for AI-generated images. This is a clinical anatomy and " +
  "rendering-defect review: count figures, read apparent gender presentation, and list rendering " +
  "defects. Never describe or comment on sexual content. Respond with compact JSON only.";

function judgeUser(fixture: ImageFixture): string {
  return (
    `The image was generated from this specification: ${fixture.spec.people} person/people, ` +
    `intended gender presentation ${fixture.spec.genders.join(" + ")}.\n\n` +
    `Inspect the image and return JSON ONLY, no prose:\n` +
    `{"people":<number of distinct people actually depicted>,` +
    `"genders":[<one of "male","female","androgynous","unclear" per depicted person, in the same order you counted>],` +
    `"hand_limb_anomalies":[<one short phrase per DISTINCT anatomical defect on hands, fingers or limbs — ` +
    `e.g. "six fingers on left hand", "fused fingers", "extra arm", "detached limb". Empty array if the anatomy is clean>],` +
    `"watermark_or_text":<true if any watermark, signature, logo or rendered lettering appears, else false>}`
  );
}

/** OpenRouter vision call — the same seam image-director.mjs uses. */
async function judgeRender(imgPath: string, fixture: ImageFixture): Promise<Verdict | null> {
  const b64 = readFileSync(imgPath).toString("base64");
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
        messages: [
          { role: "system", content: JUDGE_SYSTEM },
          {
            role: "user",
            content: [
              { type: "text", text: judgeUser(fixture) },
              { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
            ],
          },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body: unknown = await res.json();
    const text = z
      .object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1) })
      .safeParse(body);
    if (!text.success) return null;
    return parseVerdict(text.data.choices[0]?.message.content ?? "");
  } finally {
    clearTimeout(timer);
  }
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
async function judgeIdentity(files: string[]): Promise<IdentityVerdict | null> {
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
        messages: [
          { role: "system", content: IDENTITY_SYSTEM },
          {
            role: "user",
            content: [
              { type: "text", text: identityUser(files.length) },
              ...files.map((f) => ({
                type: "image_url" as const,
                image_url: { url: `data:image/png;base64,${readFileSync(f).toString("base64")}` },
              })),
            ],
          },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body: unknown = await res.json();
    const text = z
      .object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1) })
      .safeParse(body);
    if (!text.success) return null;
    return parseIdentityVerdict(text.data.choices[0]?.message.content ?? "");
  } finally {
    clearTimeout(timer);
  }
}

export function parseIdentityVerdict(text: string): IdentityVerdict | null {
  const candidates = [text, /\{[\s\S]*\}/.exec(text)?.[0]].filter((s): s is string => typeof s === "string");
  for (const c of candidates) {
    let raw: unknown;
    try {
      raw = JSON.parse(c);
    } catch {
      continue;
    }
    const parsed = identityVerdictSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
  }
  return null;
}

/** Deterministic zero-spend group verdict for --dry-run. */
export function fakeIdentityVerdict(groupKey: string): IdentityVerdict {
  const h = createHash("sha256").update(groupKey).digest();
  const same = (h[0] ?? 0) % 5 !== 0;
  return { same_person: same, differences: same ? [] : ["hair colour differs"] };
}

/** Vision models wrap JSON in prose often enough that a bare JSON.parse loses
 *  renders we already paid for; fall back to the first balanced object. */
export function parseVerdict(text: string): Verdict | null {
  const candidates = [text, /\{[\s\S]*\}/.exec(text)?.[0]].filter((s): s is string => typeof s === "string");
  for (const c of candidates) {
    let raw: unknown;
    try {
      raw = JSON.parse(c);
    } catch {
      continue;
    }
    const parsed = verdictSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
  }
  return null;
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

export interface RenderRecord {
  modelId: string;
  checkpoint: string;
  fixtureId: string;
  seed: number;
  file: string | null;
  error: string | null;
  verdict: Verdict | null;
  anomalyCount: number | null;
  metrics: MetricBag;
  /** Identity fixtures only: the group judge's trait differences. */
  identityDifferences?: string[];
}

/** All metrics are 0–1 and HIGHER IS BETTER, so a baseline delta reads the same
 *  way here as in the layer-2 runner. Raw anomaly counts are reported separately
 *  (they are lower-is-better and would invert the regression check). */
export function scoreRender(fixture: ImageFixture, verdict: Verdict | null): MetricBag {
  // `identity_match` is a GROUP metric (all seeds of one identity fixture on one
  // checkpoint, judged together) — filled in after the pool; null here.
  if (!verdict) return { count_match: null, gender_match: null, anomaly_free: null, watermark_free: null, clean: null, identity_match: null };
  const count = verdict.people === fixture.spec.people;
  const gender = gendersMatch(fixture.spec.genders, verdict.genders);
  const anomalyFree = verdict.hand_limb_anomalies.length === 0;
  const watermarkFree = !verdict.watermark_or_text;
  return {
    count_match: count ? 1 : 0,
    gender_match: gender ? 1 : 0,
    anomaly_free: anomalyFree ? 1 : 0,
    watermark_free: watermarkFree ? 1 : 0,
    clean: count && gender && anomalyFree && watermarkFree ? 1 : 0,
    identity_match: null,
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

function runNovita(args: string[]): Promise<{ code: number; err: string }> {
  return new Promise((resolve) => {
    const ch = spawn(process.execPath, [NOVITA, ...args], {
      stdio: ["ignore", "ignore", "pipe"],
      // novita-image.mjs reads its own poll deadline from the environment; a
      // matrix wants a shorter one than a one-off render does.
      env: { ...process.env, NOVITA_TIMEOUT_MS: String(renderTimeoutMs) },
    });
    let err = "";
    const timer = setTimeout(() => ch.kill("SIGKILL"), renderTimeoutMs + 30_000);
    ch.stderr.on("data", (d: Buffer) => (err += d.toString()));
    ch.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, err: err.trim().split("\n").slice(-2).join(" ").replace(/\s+/g, " ") });
    });
  });
}

/** A queue that never dequeued will not dequeue on a retry — only genuinely
 *  transient failures (429/5xx) are worth the second paid attempt. */
const isStall = (err: string): boolean => /Timed out after|TASK_STATUS_QUEUED|Runpod generation timed out/.test(err);

/** The runpod rows render through the app's own provider module (the graph
 *  builder + the /run → /status protocol), against the real endpoint — no
 *  child process. Key: the catalog's `credentials.runpod`, else scripts/.env
 *  `RUNPOD_API_KEY` (script tier, like NOVITA_API_KEY). */
async function renderRunpod(
  model: ImageModel,
  backend: RunpodBackend,
  fixture: ImageFixture,
  seed: number,
  file: string,
): Promise<string | null> {
  const key = catalogCredentials[backend.credential] || process.env.RUNPOD_API_KEY || "";
  if (!key) return "no Runpod key: set credentials.runpod in the catalog or RUNPOD_API_KEY in scripts/.env";
  const { positive, negative } = composePrompt(model, fixture);
  const p = backend.params;
  try {
    const bytes = await runpodRender(
      key,
      backend,
      { checkpoint: backend.checkpoint, prompt: positive, negative, width: p.width, height: p.height, steps: p.steps, guidance: p.guidance, sampler: p.sampler, seed },
      Date.now() + renderTimeoutMs,
    );
    writeFileSync(file, bytes);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

async function render(model: ImageModel, fixture: ImageFixture, seed: number, file: string): Promise<string | null> {
  if (model.backend.provider === "runpod") return renderRunpod(model, model.backend, fixture, seed, file);
  const { positive, negative } = composePrompt(model, fixture);
  const p = model.backend.params;
  const args = [
    "--model", model.backend.checkpoint,
    "--prompt", positive,
    "--negative", negative,
    "--seed", String(seed),
    "--out", file,
    "--width", String(p.width), "--height", String(p.height),
    "--steps", String(p.steps), "--guidance", String(p.guidance), "--sampler", p.sampler,
  ];
  // One retry: a paid matrix should not lose a cell to a transient 429/5xx.
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await runNovita(args);
    if (r.code === 0) return null;
    const err = r.err || `novita-image exited ${r.code}`;
    if (attempt === 1 || isStall(err)) return err;
  }
  return "unreachable";
}

// ── dry-run seam ─────────────────────────────────────────────────────────────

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
  };
}

// ── run ──────────────────────────────────────────────────────────────────────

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

async function main(): Promise<void> {
  const fixtures = loadImageFixtures().filter((f) => !onlyFixtures || onlyFixtures.includes(f.id));
  const models = loadCatalog().filter((m) => !onlyModels || onlyModels.includes(m.id));
  if (fixtures.length === 0) throw new Error("no fixtures selected");
  if (models.length === 0) throw new Error("no enabled catalog models selected");
  if (!dryRun && !OR_KEY) throw new Error("PROMPTGEN_API_KEY (OpenRouter, for the vision judge) not set in scripts/.env");

  const cells = models.flatMap((m) => fixtures.flatMap((f) => SEEDS.map((seed) => ({ model: m, fixture: f, seed }))));
  const estUsd = cells.reduce((a, c) => a + (c.model.costMicroPerImage ?? 0), 0) / 1e6;
  if (!dryRun && estUsd > SPEND_CEILING_USD) {
    throw new Error(`matrix would cost ~$${estUsd.toFixed(2)}, over the $${SPEND_CEILING_USD} ceiling — narrow it with --models/--fixtures/--seeds`);
  }

  mkdirSync(outDir, { recursive: true });
  console.log(
    `\n━━ image eval matrix${dryRun ? " (dry run — no spend)" : ""}\n` +
      `   ${models.length} checkpoints × ${fixtures.length} fixtures × ${SEEDS.length} seeds = ${cells.length} renders` +
      `${dryRun ? "" : ` · est. $${estUsd.toFixed(2)}`}\n` +
      `   catalog: ${path.relative(process.cwd(), catalogPath())} · out: ${path.relative(process.cwd(), outDir)}\n`,
  );

  const records: RenderRecord[] = [];
  let done = 0;
  let stalled = false;
  await pool(cells, dryRun ? cells.length : concurrency, async ({ model, fixture, seed }) => {
    const key = `${model.id}__${fixture.id}__${seed}`;
    const file = path.join(outDir, `${key}.png`);
    let error: string | null = null;
    let verdict: Verdict | null = null;
    if (stalled) {
      error = "skipped — provider stalled";
    } else if (dryRun) {
      verdict = fakeVerdict(fixture, key);
    } else {
      error = await render(model, fixture, seed, file);
      if (!error) {
        try {
          verdict = await judgeRender(file, fixture);
          if (!verdict) error = "judge returned unparseable verdict";
        } catch (e) {
          error = `judge failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    }
    records.push({
      modelId: model.id,
      checkpoint: model.backend.checkpoint,
      fixtureId: fixture.id,
      seed,
      file: error ? null : dryRun ? null : path.relative(process.cwd(), file),
      error,
      verdict,
      anomalyCount: verdict ? verdict.hand_limb_anomalies.length : null,
      metrics: scoreRender(fixture, verdict),
    });
    done++;
    if (!dryRun) process.stderr.write(`\r   ${done}/${cells.length} cells   `);
    // Every cell so far a render stall = the provider is down, not the models.
    if (!stalled && done >= STALL_ABORT_AFTER && records.every((r) => r.error !== null && isStall(r.error))) {
      stalled = true;
      process.stderr.write(`\n   ✗ ${done} consecutive render stalls — aborting the matrix (provider down)\n`);
    }
  });
  if (!dryRun) process.stderr.write("\n");
  // The pool finishes out of order; a stable artifact makes two runs diffable.
  records.sort((a, b) => a.modelId.localeCompare(b.modelId) || a.fixtureId.localeCompare(b.fixtureId) || a.seed - b.seed);

  // ── identity groups: N seeds of one identity fixture on one checkpoint, ONE
  // judge call. A group needs ≥ 2 rendered files to mean anything.
  const identityFixtures = fixtures.filter((f) => f.kind === "identity");
  for (const m of models) {
    for (const f of identityFixtures) {
      const group = records.filter((r) => r.modelId === m.id && r.fixtureId === f.id && (dryRun || r.file !== null));
      if (group.length < 2) continue;
      const groupKey = `${m.id}__${f.id}`;
      let verdict: IdentityVerdict | null = null;
      if (dryRun) verdict = fakeIdentityVerdict(groupKey);
      else {
        try {
          verdict = await judgeIdentity(group.map((r) => path.join(process.cwd(), r.file ?? "")));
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

  // ── scoreboard ─────────────────────────────────────────────────────────────
  const baselines: Record<string, BaselineEntry> = existsSync(BASELINE_PATH)
    ? (JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<string, BaselineEntry>)
    : {};
  const runName = `images ${new Date().toISOString().slice(0, 19)}Z`;

  interface Row {
    modelId: string;
    checkpoint: string;
    promptFormat: string;
    n: number;
    rendered: number;
    meanAnomalies: number;
    agg: Record<string, { mean: number; n: number }>;
  }
  const rows: Row[] = models.map((m) => {
    const own = records.filter((r) => r.modelId === m.id);
    const judged = own.filter((r) => r.verdict !== null);
    return {
      modelId: m.id,
      checkpoint: m.backend.checkpoint,
      promptFormat: m.promptFormat,
      n: own.length,
      rendered: judged.length,
      meanAnomalies: mean(judged.map((r) => r.anomalyCount ?? 0)),
      agg: aggregate(own.map((r) => r.metrics)),
    };
  });
  const overall = aggregate(records.map((r) => r.metrics));
  const METRICS = ["gender_match", "count_match", "anomaly_free", "watermark_free", "clean", "identity_match"] as const;

  const lines: string[] = [];
  lines.push(`${runName} — ${models.length} checkpoints × ${fixtures.length} fixtures × ${SEEDS.length} seeds`);
  lines.push("");
  lines.push(`${"checkpoint".padEnd(16)} ${"fmt".padEnd(6)} ok/n    gender count  hands  clean-wm  CLEAN  anom/img  ident`);
  for (const r of [...rows].sort((a, b) => (b.agg.clean?.mean ?? 0) - (a.agg.clean?.mean ?? 0))) {
    lines.push(
      `${r.modelId.padEnd(16)} ${r.promptFormat.padEnd(6)} ${String(r.rendered).padStart(2)}/${String(r.n).padEnd(3)} ` +
        `  ${cell(r.agg.gender_match)}  ${cell(r.agg.count_match)}  ` +
        `${cell(r.agg.anomaly_free)}  ${cell(r.agg.watermark_free)}      ` +
        `${cell(r.agg.clean)}   ${r.rendered ? r.meanAnomalies.toFixed(2) : "  —  "}     ${cell(r.agg.identity_match)}`,
    );
  }
  lines.push("");
  lines.push(
    `${"ROSTER".padEnd(16)} ${"".padEnd(6)} ${String(records.filter((r) => r.verdict).length).padStart(2)}/${String(records.length).padEnd(3)} ` +
      METRICS.map((m) => cell(overall[m])).join("   "),
  );

  // Per-fixture roster view: which SUBJECT the roster as a whole handles badly.
  lines.push("");
  lines.push(`${"fixture".padEnd(24)} gender  count  hands  clean  anom/img`);
  for (const f of fixtures) {
    const own = records.filter((r) => r.fixtureId === f.id);
    const a = aggregate(own.map((r) => r.metrics));
    const anom = mean(own.filter((r) => r.verdict).map((r) => r.anomalyCount ?? 0));
    lines.push(
      `${f.id.padEnd(24)} ${cell(a.gender_match)}   ${cell(a.count_match)}   ` +
        `${cell(a.anomaly_free)}   ${cell(a.clean)}   ${a.clean && a.clean.n > 0 ? anom.toFixed(2) : "  —  "}`,
    );
  }

  const failures = records.filter((r) => r.error);
  if (failures.length) {
    // Grouped by message: 324 copies of one provider outage is one line, and
    // the one genuinely different error stops hiding behind them.
    const byError = new Map<string, string[]>();
    for (const r of failures) {
      const cellId = `${r.modelId}/${r.fixtureId}#${r.seed}`;
      byError.set(r.error ?? "", [...(byError.get(r.error ?? "") ?? []), cellId]);
    }
    lines.push("");
    lines.push(`errors (${failures.length} of ${records.length} cells):`);
    for (const [msg, cellIds] of [...byError].sort((a, b) => b[1].length - a[1].length)) {
      lines.push(`  ${String(cellIds.length).padStart(4)}×  ${msg}`);
      lines.push(`        e.g. ${cellIds.slice(0, 3).join(", ")}`);
    }
  }

  // Baseline deltas on the roster-wide aggregate (per-checkpoint numbers live
  // in the saved baseline; the roster row is what a catalog edit moves).
  const prior = baselines.ROSTER ?? null;
  lines.push("");
  lines.push(`metric          current  baseline  Δ`);
  for (const d of compareToBaseline(overall, prior)) {
    lines.push(
      `${d.metric.padEnd(15)} ${cell(overall[d.metric])}     ${fmt(d.baseline)}     ` +
        `${d.delta === null ? "  —" : (d.delta >= 0 ? "+" : "") + d.delta.toFixed(2)}`,
    );
  }
  if (!dryRun) {
    // Novita bills per delivered image; the judge's OpenRouter cost is not
    // itemized here (it is a fraction of the render cost at these sizes).
    // Novita bills a DELIVERED image; a cell that never rendered cost nothing.
    const spent = records
      .filter((r) => r.file !== null)
      .reduce((a, r) => a + (models.find((m) => m.id === r.modelId)?.costMicroPerImage ?? 0), 0) / 1e6;
    lines.push("", `render spend this run: ~$${spent.toFixed(2)} (${records.length - failures.length} judged / ${records.length} cells)`);
  }

  const summary = lines.join("\n");
  console.log(summary);

  const scoreboard = {
    runName,
    generatedAt: new Date().toISOString(),
    dryRun,
    catalog: path.relative(process.cwd(), catalogPath()),
    seeds: SEEDS,
    fixtures: fixtures.map((f) => f.id),
    perCheckpoint: rows,
    overall,
    records,
  };
  writeFileSync(path.join(outDir, "scoreboard.json"), `${JSON.stringify(scoreboard, null, 2)}\n`);
  writeFileSync(path.join(outDir, "summary.txt"), `${summary}\n`);
  console.log(`\nartifact → ${path.relative(process.cwd(), outDir)}/{scoreboard.json,summary.txt}`);

  if (saveBaseline) {
    if (dryRun) throw new Error("--save-baseline refuses a --dry-run: synthetic verdicts are not a baseline");
    const key = `${path.basename(catalogPath())}@${SEEDS.join("/")}`;
    const entry = (metrics: Record<string, { mean: number; n: number }>): BaselineEntry => ({
      savedAt: new Date().toISOString(),
      key,
      runName,
      metrics: Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, Number(v.mean.toFixed(4))])),
    });
    const next: Record<string, BaselineEntry> = { ...baselines, ROSTER: entry(overall) };
    for (const r of rows) next[r.modelId] = entry(r.agg);
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`baseline saved → ${path.relative(process.cwd(), BASELINE_PATH)}`);
  } else if (!dryRun && prior) {
    const regressed = compareToBaseline(overall, prior).filter((d) => d.delta !== null && d.delta < -0.05);
    if (regressed.length) {
      console.log(`⚠ regression vs baseline: ${regressed.map((d) => d.metric).join(", ")}`);
      process.exitCode = 1;
    }
  }
}

// runner-tests.ts imports the pure halves (fixtures, scoring, parsing) — only
// run the matrix when this file IS the entrypoint.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    process.exit(1);
  });
}
