// The §5 layer-2 scored eval runner. PAID (on the dedicated playground test
// credential), on demand — the number a prompt/pin change must not regress.
//
//   npm run eval -- <chargen|memory|summariser>
//        [--case <id>] [--n 3] [--model <catalogId>] [--judge char-deep]
//        [--dry-run] [--save-baseline]
//
// Per case it executes the ACTIVE prompt+pin N times through the production
// call paths (playground for registry tasks; extractEntities / summariseSlice
// with the testApiKey seam for the memory tier), applies the 10a Layer-1
// validators + the pinned LLM judges (judges.ts — never the model under test),
// mirrors every attempt as a Langfuse trace + dataset-run item with NUMERIC
// scores, and prints a scoreboard against scripts/evals/baselines.json.
//
// --dry-run = CHAR_FAKE_INFERENCE + FakePlatform + fakeJudge: zero spend, the
// CI-safe plumbing pass (runner-tests.ts drives it).

import "./env.ts"; // FIRST: dotenv + dry-run seams before any src module loads
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  chargenVariables,
  loadFixtures,
  toChatMessages,
  toRoster,
  EVAL_FLOWS,
  type ChargenCase,
  type EvalFlow,
  type MemoryCase,
  type SummariserCase,
} from "./fixtures.ts";
import {
  aggregate,
  compareToBaseline,
  scoreEntities,
  normalizeName,
  type BaselineEntry,
  type MetricBag,
} from "./scoring.ts";
import {
  DEFAULT_JUDGE_MODEL,
  canonPrompt,
  canonScore,
  canonVerdictSchema,
  faithfulnessPrompt,
  faithfulnessScore,
  faithfulnessVerdictSchema,
  fakeJudge,
  makeJudge,
  registerPrompt,
  registerScore,
  registerVerdictSchema,
  summaryPrompt,
  summaryScores,
  summaryVerdictSchema,
  voicePrompt,
  voiceScore,
  voiceVerdictSchema,
  type Judge,
} from "./judges.ts";
import { missingDialogueQuotes, placeholderProblems, singleQuotedDialogue } from "./validators.ts";

// ── args (before any src import runs its env reads) ──────────────────────────

const argv = process.argv.slice(2);
function flagValue(name: string): string | null {
  const i = argv.indexOf(name);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v !== undefined && !v.startsWith("--") ? v : null;
}
const flow = argv.find((a) => !a.startsWith("--") && (EVAL_FLOWS as readonly string[]).includes(a)) as
  | EvalFlow
  | undefined;
const dryRun = argv.includes("--dry-run");
const saveBaseline = argv.includes("--save-baseline");
const onlyCase = flagValue("--case");
const attemptsPerCase = Math.max(1, Number(flagValue("--n") ?? 3) || 3);
const modelOverride = flagValue("--model");
const judgeId = flagValue("--judge") ?? DEFAULT_JUDGE_MODEL;

if (!flow) {
  console.error(`usage: npm run eval -- <${EVAL_FLOWS.join("|")}> [--case id] [--n 3] [--model X] [--judge ${DEFAULT_JUDGE_MODEL}] [--dry-run] [--save-baseline]`);
  process.exit(2);
}

// src imports AFTER env is settled (env.ts ran first; the fake seam and
// platform selector read env at call time).
const { runPlaygroundTest } = await import("../../src/lib/prompts/playground.ts");
const { getActivePrompt } = await import("../../src/lib/prompts/prompt-store.ts");
const { getPromptPlatform } = await import("../../src/lib/prompts/platform.ts");
const { resolveCatalogModel, resolveExtractionModel, resolveSummaryModel } = await import(
  "../../src/lib/billing/char-catalog.ts"
);
const { extractEntities } = await import("../../src/lib/entity-extraction/index.ts");
const { summariseSlice, summaryAttemptFailed } = await import("../../src/lib/memory/summariser.ts");
const { DEFAULT_SUMMARY_PROMPT } = await import("../../src/lib/prompts/defaults.ts");
const { DEFAULT_CONNECTION } = await import("../../src/lib/settings/settings-schema.ts");
const { renderTranscript } = await import("../../src/lib/memory/memory-prompts.ts");
const { SYSTEM_PROMPT } = await import("../../src/lib/entity-extraction/schema.ts");
const {
  creatorProfileResultSchema,
  creatorOpeningResultSchema,
  creatorGreetingsResultSchema,
  creatorDialogueResultSchema,
} = await import("../../src/lib/characters/creator-schema.ts");
const { createHash } = await import("node:crypto");
type CharModel = import("../../src/lib/billing/char-catalog.ts").CharModel;

/** All eval side-writes (test runs, usage rows, analytics) key on this id —
 *  greppable, never a real account. */
const EVAL_USER_ID = "eval-harness";
const SPEND_WARN_USD = 10;
const SPEND_ABORT_USD = 25;
const BASELINES_PATH = path.join(process.cwd(), "scripts", "evals", "baselines.json");

// ── spend meter ──────────────────────────────────────────────────────────────

let spentUsd = 0;
function addSpend(usd: number | null | undefined): void {
  spentUsd += usd ?? 0;
  if (spentUsd > SPEND_ABORT_USD)
    throw new Error(`spend guard: $${spentUsd.toFixed(2)} exceeds the $${SPEND_ABORT_USD} session cap — aborting`);
}

// ── platform plumbing ────────────────────────────────────────────────────────

const platform = getPromptPlatform();
function datasetApi() {
  const { ensureDataset, upsertDatasetItem, linkDatasetRunItem } = platform;
  if (!ensureDataset || !upsertDatasetItem || !linkDatasetRunItem)
    throw new Error("the active prompt platform has no dataset API — eval scores would be lost");
  return {
    ensureDataset: ensureDataset.bind(platform),
    upsertDatasetItem: upsertDatasetItem.bind(platform),
    linkDatasetRunItem: linkDatasetRunItem.bind(platform),
  };
}
const datasets = datasetApi();

interface AttemptRecord {
  caseId: string;
  attempt: number;
  input: unknown;
  output: string | null;
  costMicro: number | null;
  durationMs: number | null;
  model: string;
  issues: string[];
  metrics: MetricBag;
}

/** Mirror one attempt: trace + numeric scores + dataset-run link. */
async function recordAttempt(datasetName: string, runName: string, runMeta: Record<string, unknown>, a: AttemptRecord): Promise<void> {
  const traceId = randomUUID();
  await platform.writeTrace({
    id: traceId,
    userId: EVAL_USER_ID,
    task: `eval_${flow}`,
    promptId: null,
    model: a.model,
    groupId: null,
    attempt: a.attempt,
    input: typeof a.input === "string" ? a.input : JSON.stringify(a.input),
    output: a.output,
    costMicro: a.costMicro,
    durationMs: a.durationMs,
    outcome: null,
    finalText: null,
    createdAt: new Date().toISOString(),
    metadata: { caseId: a.caseId, issues: a.issues.slice(0, 20), runName },
  });
  for (const [name, value] of Object.entries(a.metrics)) {
    if (typeof value === "number") await platform.writeScore({ traceId, name, value });
  }
  await datasets.linkDatasetRunItem({
    dataset: datasetName,
    runName,
    runMetadata: runMeta,
    itemId: `${datasetName}:${a.caseId}`,
    traceId,
  });
}

function sha12(s: string): string {
  return createHash("sha256").update(s).digest("hex").slice(0, 12);
}

function requireTestKey(): string {
  if (dryRun) return "fake";
  const k = process.env.CHAR_PROMPT_TEST_API_KEY?.trim();
  if (!k) throw new Error("CHAR_PROMPT_TEST_API_KEY is not set — eval runs never use production credentials");
  return k;
}

/** Belt over every inner timeout: a live run sat 25 minutes on one attempt
 *  with an ESTABLISHED socket even though the call paths pass AbortSignals —
 *  whatever the leak, the harness must make forward progress. */
const ATTEMPT_DEADLINE_MS = 5 * 60_000;
function withDeadline<T>(label: string, p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label}: eval hard deadline (${ATTEMPT_DEADLINE_MS / 1000}s)`)), ATTEMPT_DEADLINE_MS);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** One attempt's execution with a single retry on a thrown provider error
 *  (upstream 429s killed a live run mid-way) — a second failure scores the
 *  attempt dead (null result) instead of aborting the whole paid run. */
async function tryAttempt<T>(label: string, issues: string[], fn: () => Promise<T>): Promise<T | null> {
  for (let i = 0; i < 2; i++) {
    try {
      return await withDeadline(label, fn());
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 160);
      if (i === 0) {
        console.log(`    … ${label} threw (${msg}) — retrying in 20s`);
        await new Promise((r) => setTimeout(r, 20_000));
      } else {
        issues.push(`${label} failed twice: ${msg}`);
      }
    }
  }
  return null;
}

/** A judge failure costs that metric (null) and records the reason — it must
 *  never kill a paid run mid-way (learned live: a truncated verdict aborted a
 *  48-generation baseline at case 2). */
async function tryJudge<T>(
  label: string,
  issues: string[],
  fn: () => Promise<{ verdict: T; costUsd: number | null }>,
): Promise<T | null> {
  try {
    const r = await withDeadline(`judge ${label}`, fn());
    addSpend(r.costUsd);
    return r.verdict;
  } catch (err) {
    issues.push(`judge ${label} failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}`);
    return null;
  }
}

/** The spec's hard rule: the judge must never be the model under test. */
function assertJudgeDisjoint(judge: Judge, underTest: { id: string; backend: string }[]): void {
  for (const m of underTest) {
    if (judge.modelId === m.id || judge.backendModel === m.backend)
      throw new Error(`judge "${judge.modelId}" (${judge.backendModel}) is a model under test — pick another with --judge`);
  }
}

// ── chargen ──────────────────────────────────────────────────────────────────

/** Which output fields carry dialogue (quote-convention + placeholder rules). */
function chargenTexts(task: ChargenCase["task"], output: string): { all: string; dialogue: string[]; requireUser: boolean; requireQuoted: boolean } {
  const parse = <T>(schema: z.ZodType<T>): T => schema.parse(JSON.parse(output));
  switch (task) {
    case "creator_build_profile": {
      const o = parse(creatorProfileResultSchema);
      return { all: `${o.description}\n${o.personality}`, dialogue: [], requireUser: false, requireQuoted: false };
    }
    case "creator_build_opening": {
      const o = parse(creatorOpeningResultSchema);
      return { all: `${o.story}\n${o.firstMessage}`, dialogue: [o.firstMessage], requireUser: true, requireQuoted: true };
    }
    case "creator_build_greetings": {
      const o = parse(creatorGreetingsResultSchema);
      return { all: o.alternateGreetings.join("\n"), dialogue: o.alternateGreetings, requireUser: true, requireQuoted: true };
    }
    case "creator_build_dialogue": {
      const o = parse(creatorDialogueResultSchema);
      return { all: o.messageExample, dialogue: [o.messageExample], requireUser: true, requireQuoted: false };
    }
  }
}

async function runChargen(judge: Judge): Promise<{ dataset: string; runName: string; key: string; records: AttemptRecord[] }> {
  const { cases } = loadFixtures("chargen");
  const picked = cases.filter((c) => !onlyCase || c.id === onlyCase);
  if (picked.length === 0) throw new Error(`no chargen case matches --case ${onlyCase}`);

  const tasks = [...new Set(picked.map((c) => c.task))];
  const prompts = new Map<string, Awaited<ReturnType<typeof getActivePrompt>>>();
  const underTest: { id: string; backend: string }[] = [];
  for (const t of tasks) {
    const p = await getActivePrompt(t);
    prompts.set(t, p);
    const m = await resolveCatalogModel(p.model);
    underTest.push({ id: p.model, backend: m?.backends[0]?.model ?? p.model });
  }
  if (!dryRun) assertJudgeDisjoint(judge, underTest);

  const key = tasks
    .map((t) => `${t.replace("creator_build_", "")}:v${prompts.get(t)?.version}`)
    .sort()
    .join(",");
  const records: AttemptRecord[] = [];

  for (const c of picked) {
    const prompt = prompts.get(c.task);
    if (!prompt) continue;
    const variables = chargenVariables(c);
    for (let attempt = 1; attempt <= attemptsPerCase; attempt++) {
      const issues: string[] = [];
      const r = await tryAttempt(c.task, issues, async () => {
        const out = await runPlaygroundTest({
          task: c.task,
          template: prompt.template,
          model: prompt.model,
          variables,
          adminUserId: EVAL_USER_ID,
          skipRateLimit: true,
        });
        if (!out.ok) throw new Error(`playground refused (${out.code}): ${out.message}`);
        return out.result;
      });
      if (!r) {
        const metrics: MetricBag = { contract_pass: 0, validator_pass: null, canon_consistency: null, voice_match: null, register_fidelity: null };
        records.push({ caseId: c.id, attempt, input: variables, output: null, costMicro: null, durationMs: null, model: prompt.model, issues, metrics });
        progress(c.id, attempt, metrics, issues);
        continue;
      }
      addSpend((r.costMicro ?? 0) / 1_000_000);

      const metrics: MetricBag = { contract_pass: r.passed ? 1 : 0, validator_pass: null, canon_consistency: null, voice_match: null, register_fidelity: null };
      issues.push(...r.issues);
      if (r.passed && r.output) {
        const texts = chargenTexts(c.task, r.output);
        for (const d of texts.dialogue) {
          issues.push(...singleQuotedDialogue(d));
          // The miss the single-quote grader is blind to: speech with no marks
          // at all, which is how an unquoted first_mes shipped (2/3 live).
          if (texts.requireQuoted) issues.push(...missingDialogueQuotes(d));
        }
        issues.push(...placeholderProblems(texts.all, texts.requireUser ? ["user"] : []));
        metrics.validator_pass = issues.length === 0 ? 1 : 0;

        const canon = await tryJudge("canon_consistency", issues, () =>
          judge.call("canon_consistency", canonVerdictSchema, ...promptPair(canonPrompt(JSON.stringify(c.blueprint), texts.all))),
        );
        if (canon) {
          metrics.canon_consistency = canonScore(canon);
          issues.push(...canon.contradictions.map((x) => `canon: ${x.claim} (${x.why})`));
        }

        // Flaws audit §4: the sexual spine must survive into every section at
        // the pinned register, and a wholesome blueprint must stay unsexualised.
        const reg = await tryJudge("register_fidelity", issues, () =>
          judge.call("register_fidelity", registerVerdictSchema, ...promptPair(registerPrompt(c.blueprint, texts.all))),
        );
        if (reg) {
          metrics.register_fidelity = registerScore(reg);
          if (reg.sexualizedWholesome) issues.push(`register: sexualised a wholesome blueprint (${reg.reasoning})`);
          if (reg.softened) issues.push(`register: softened below "${c.blueprint.register}" (${reg.reasoning})`);
          issues.push(...reg.missing.map((m) => `register: missing pinned element — ${m}`));
        }

        if (texts.dialogue.length > 0) {
          const voice = await tryJudge("voice_match", issues, () =>
            judge.call(
              "voice_match",
              voiceVerdictSchema,
              ...promptPair(voicePrompt(c.blueprint.voice.calibration_line, c.blueprint.voice.register, c.blueprint.voice.tics, texts.dialogue.join("\n---\n"))),
            ),
          );
          if (voice) {
            metrics.voice_match = voiceScore(voice);
            if (voice.verdict !== "match") issues.push(`voice ${voice.verdict}: ${voice.reasoning}`);
          }
        }
      }
      records.push({
        caseId: c.id,
        attempt,
        input: variables,
        output: r.output,
        costMicro: r.costMicro,
        durationMs: r.durationMs,
        model: prompt.model,
        issues,
        metrics,
      });
      progress(c.id, attempt, metrics, issues);
    }
  }
  return { dataset: "eval-chargen", runName: `chargen ${key} ${runStamp()}`, key, records };
}

// ── memory ───────────────────────────────────────────────────────────────────

async function runMemory(judge: Judge): Promise<{ dataset: string; runName: string; key: string; records: AttemptRecord[] }> {
  const { cases } = loadFixtures("memory");
  const picked = cases.filter((c) => !onlyCase || c.id === onlyCase);
  if (picked.length === 0) throw new Error(`no memory case matches --case ${onlyCase}`);

  const model: CharModel | null = modelOverride ? await resolveCatalogModel(modelOverride) : await resolveExtractionModel();
  if (!model) throw new Error(modelOverride ? `--model ${modelOverride} not in catalog` : "no extraction pin configured");
  if (!dryRun) assertJudgeDisjoint(judge, [{ id: model.id, backend: model.backends[0]?.model ?? model.id }]);
  const testApiKey = requireTestKey();
  const key = `${sha12(SYSTEM_PROMPT)}@${model.id}`;
  const records: AttemptRecord[] = [];

  for (const c of picked) {
    const messages = toChatMessages(c.transcript);
    const roster = toRoster(c.id, c.roster);
    for (let attempt = 1; attempt <= attemptsPerCase; attempt++) {
      const issues: string[] = [];
      const metrics: MetricBag = {
        extraction_success: 0,
        precision: null,
        recall: null,
        forbidden_avoided: null,
        desc_faithfulness: null,
        scene_score: null,
      };
      const r = await tryAttempt("extraction", issues, () =>
        extractEntities({
          userId: EVAL_USER_ID,
          characterName: c.characterName,
          userName: c.userName,
          roster,
          messages,
          connection: DEFAULT_CONNECTION,
          charModel: model,
          currentScene: c.currentScene ?? null,
          testApiKey,
        }),
      );
      if (!r) {
        records.push({ caseId: c.id, attempt, input: { transcript: c.transcript, roster: c.roster }, output: null, costMicro: null, durationMs: null, model: model.id, issues, metrics });
        progress(c.id, attempt, metrics, issues);
        continue;
      }
      addSpend(r.costUsd);
      metrics.extraction_success = r.outcome === "failed" ? 0 : 1;
      if (r.outcome === "failed") {
        issues.push(`extraction failed: ${r.reason ?? "unknown"}`);
      } else {
        const upserts = r.upserts.filter((u) => u.op !== "forget");
        const s = scoreEntities(c.golden.entities, c.golden.forbidden, upserts);
        metrics.precision = s.precision;
        metrics.recall = s.recall;
        metrics.forbidden_avoided = s.forbiddenHits.length === 0 ? 1 : 0;
        if (s.missed.length) issues.push(`missed: ${s.missed.join(", ")}`);
        if (s.spurious.length) issues.push(`spurious: ${s.spurious.join(", ")}`);
        if (s.forbiddenHits.length) issues.push(`forbidden extracted: ${s.forbiddenHits.join(", ")}`);

        if (c.golden.scene) metrics.scene_score = sceneScore(c.golden.scene, r.scene);

        const described = upserts
          .filter((u) => (u.description ?? "").trim() || (u.state ?? "").trim())
          .map((u) => ({ name: u.name, description: u.description ?? "", state: u.state ?? "" }));
        if (described.length > 0) {
          const f = await tryJudge("description_faithfulness", issues, () =>
            judge.call(
              "description_faithfulness",
              faithfulnessVerdictSchema,
              ...promptPair(
                faithfulnessPrompt(
                  renderTranscript(messages, c.characterName, c.userName),
                  described,
                  c.roster.map((e) => ({ name: e.name, description: e.description, state: e.state })),
                ),
              ),
            ),
          );
          if (f) {
            metrics.desc_faithfulness = faithfulnessScore(f);
            issues.push(...f.entities.filter((e) => !e.supported).map((e) => `unfaithful: ${e.name} (${e.why})`));
          }
        } else {
          metrics.desc_faithfulness = upserts.length === 0 ? null : 0;
        }
      }
      records.push({
        caseId: c.id,
        attempt,
        input: { transcript: c.transcript, roster: c.roster },
        output: r.rawText || null,
        costMicro: r.costUsd == null ? null : Math.round(r.costUsd * 1_000_000),
        durationMs: r.durationMs,
        model: model.id,
        issues,
        metrics,
      });
      progress(c.id, attempt, metrics, issues);
    }
  }
  return { dataset: "eval-memory", runName: `memory ${key} ${runStamp()}`, key, records };
}

/** Fractional overlap between the golden scene and the extracted one: text
 *  fields match on normalized containment either way; `present` is the
 *  fraction of golden names found. Missing extracted scene with a golden = 0. */
function sceneScore(golden: NonNullable<MemoryCase["golden"]["scene"]>, extracted: { location?: string; time?: string; inProgress?: string; present?: string[] } | null): number {
  const parts: number[] = [];
  const textMatch = (g?: string, e?: string): number => {
    if (!g) return NaN;
    if (!e) return 0;
    const gn = normalizeName(g);
    const en = normalizeName(e);
    return gn.includes(en) || en.includes(gn) ? 1 : 0;
  };
  for (const [g, e] of [
    [golden.location, extracted?.location],
    [golden.time, extracted?.time],
    [golden.inProgress, extracted?.inProgress],
  ] as const) {
    const v = textMatch(g, e);
    if (!Number.isNaN(v)) parts.push(v);
  }
  if (golden.present && golden.present.length > 0) {
    const found = golden.present.filter((g) =>
      (extracted?.present ?? []).some((e) => normalizeName(e) === normalizeName(g) || normalizeName(e).includes(normalizeName(g)) || normalizeName(g).includes(normalizeName(e))),
    );
    parts.push(found.length / golden.present.length);
  }
  return parts.length === 0 ? 1 : parts.reduce((a, b) => a + b, 0) / parts.length;
}

// ── summariser ───────────────────────────────────────────────────────────────

async function runSummariser(judge: Judge): Promise<{ dataset: string; runName: string; key: string; records: AttemptRecord[] }> {
  const { cases } = loadFixtures("summariser");
  const picked = cases.filter((c) => !onlyCase || c.id === onlyCase);
  if (picked.length === 0) throw new Error(`no summariser case matches --case ${onlyCase}`);

  const model: CharModel | null = modelOverride ? await resolveCatalogModel(modelOverride) : await resolveSummaryModel();
  if (!model)
    throw new Error(
      modelOverride ? `--model ${modelOverride} not in catalog` : "summaryModelId is unset (S1 ships unpinned) — name a candidate with --model, e.g. --model char-extract",
    );
  if (!dryRun) assertJudgeDisjoint(judge, [{ id: model.id, backend: model.backends[0]?.model ?? model.id }]);
  const testApiKey = requireTestKey();
  const key = `${sha12(DEFAULT_SUMMARY_PROMPT)}@${model.id}`;
  const records: AttemptRecord[] = [];

  for (const c of picked) {
    const messages = toChatMessages(c.transcript);
    for (let attempt = 1; attempt <= attemptsPerCase; attempt++) {
      const issues: string[] = [];
      const metrics: MetricBag = { summary_success: 0, coverage: null, faithfulness: null };
      const r = await tryAttempt("summarise", issues, () =>
        summariseSlice({
          userId: EVAL_USER_ID,
          characterName: c.characterName,
          userName: c.userName,
          promptTemplate: DEFAULT_SUMMARY_PROMPT,
          previousSummary: c.previousSummary,
          messages,
          connection: DEFAULT_CONNECTION,
          charModel: model,
          testApiKey,
        }),
      );
      if (!r) {
        records.push({ caseId: c.id, attempt, input: { transcript: c.transcript, previousSummary: c.previousSummary }, output: null, costMicro: null, durationMs: null, model: model.id, issues, metrics });
        progress(c.id, attempt, metrics, issues);
        continue;
      }
      addSpend(r.costUsd);

      const failed = summaryAttemptFailed(r);
      metrics.summary_success = failed ? 0 : 1;
      if (failed) {
        issues.push(`summary attempt failed (finishReason: ${r.finishReason})`);
      } else {
        const v = await tryJudge("summary_claims", issues, () =>
          judge.call(
            "summary_claims",
            summaryVerdictSchema,
            ...promptPair(summaryPrompt(renderTranscript(messages, c.characterName, c.userName), c.previousSummary, r.text)),
          ),
        );
        if (v) {
          const s = summaryScores(v);
          metrics.coverage = s.coverage;
          metrics.faithfulness = s.faithfulness;
          issues.push(...v.transcriptClaims.filter((x) => !x.covered).map((x) => `uncovered: ${x.claim}`));
          issues.push(...v.summaryClaims.filter((x) => !x.supported).map((x) => `unsupported: ${x.claim}`));
        }
      }
      records.push({
        caseId: c.id,
        attempt,
        input: { transcript: c.transcript, previousSummary: c.previousSummary },
        output: failed ? null : r.text,
        costMicro: r.costUsd == null ? null : Math.round(r.costUsd * 1_000_000),
        durationMs: null,
        model: model.id,
        issues,
        metrics,
      });
      progress(c.id, attempt, metrics, issues);
    }
  }
  return { dataset: "eval-summariser", runName: `summariser ${key} ${runStamp()}`, key, records };
}

// ── output ───────────────────────────────────────────────────────────────────

function promptPair(p: { system: string; user: string }): [string, string] {
  return [p.system, p.user];
}

function runStamp(): string {
  return new Date().toISOString().replace(/\.\d+Z$/, "Z");
}

function fmt(v: number | null): string {
  return v === null ? "  — " : v.toFixed(2);
}

function progress(caseId: string, attempt: number, metrics: MetricBag, issues: string[]): void {
  const bag = Object.entries(metrics)
    .map(([k, v]) => `${k}=${v === null ? "—" : v.toFixed(2)}`)
    .join(" ");
  console.log(`  ${caseId}#${attempt}  ${bag}  $${spentUsd.toFixed(4)}${issues.length ? `\n    ! ${issues.slice(0, 4).join("\n    ! ")}` : ""}`);
  if (spentUsd > SPEND_WARN_USD) console.log(`  ⚠ running spend $${spentUsd.toFixed(2)} (warn threshold $${SPEND_WARN_USD})`);
}

function readBaselines(): Record<string, BaselineEntry> {
  try {
    const raw: unknown = JSON.parse(readFileSync(BASELINES_PATH, "utf8"));
    return (raw ?? {}) as Record<string, BaselineEntry>;
  } catch {
    return {};
  }
}

async function main(): Promise<void> {
  if (!flow) return; // narrowed above; keeps TS happy
  console.log(`eval ${flow} — n=${attemptsPerCase}/case, judge=${dryRun ? "fake" : judgeId}${dryRun ? " [DRY RUN]" : ""}`);
  const judge = dryRun ? fakeJudge() : await makeJudge(judgeId, requireTestKey());

  const run =
    flow === "chargen" ? await runChargen(judge) : flow === "memory" ? await runMemory(judge) : await runSummariser(judge);

  // Langfuse: dataset + items + run links + scores.
  await datasets.ensureDataset(run.dataset);
  const fixtures = loadFixtures(flow);
  for (const c of fixtures.cases) {
    const golden = (c as Partial<MemoryCase>).golden;
    await datasets.upsertDatasetItem({
      dataset: run.dataset,
      id: `${run.dataset}:${c.id}`,
      input: c,
      ...(golden ? { expectedOutput: golden } : {}),
    });
  }
  const runMeta = { key: run.key, judge: dryRun ? "fake" : judgeId, n: attemptsPerCase, user: EVAL_USER_ID };
  for (const rec of run.records) await recordAttempt(run.dataset, run.runName, runMeta, rec);

  // Scoreboard. A metric no attempt carried (n=0) is excluded entirely — its
  // aggregate mean of 0 vs a real baseline would fabricate a regression (a
  // --case dry run tripped exactly that).
  const aggAll = aggregate(run.records.map((r) => r.metrics));
  const agg = Object.fromEntries(Object.entries(aggAll).filter(([, v]) => v.n > 0));
  const baselines = readBaselines();
  const baseline = baselines[flow] ?? null;
  const deltas = compareToBaseline(agg, baseline);

  console.log(`\n━━ ${flow} scoreboard — ${run.runName}`);
  console.log(`   metric               current  baseline  Δ        (n)`);
  for (const d of deltas) {
    const cur = agg[d.metric];
    console.log(
      `   ${d.metric.padEnd(20)} ${fmt(d.current)}     ${fmt(d.baseline)}     ${d.delta === null ? "  — " : (d.delta >= 0 ? "+" : "") + d.delta.toFixed(2)}    (${cur?.n ?? 0})`,
    );
  }
  const worst = run.records.filter((r) => r.issues.length > 0);
  if (worst.length) {
    console.log(`\n   worst offenders (${worst.length} attempts with issues):`);
    for (const r of worst.slice(0, 10)) console.log(`   - ${r.caseId}#${r.attempt}: ${r.issues[0]}`);
  }
  console.log(`\n   total spend this run: $${spentUsd.toFixed(4)}`);

  if (saveBaseline) {
    baselines[flow] = {
      savedAt: new Date().toISOString(),
      key: run.key,
      runName: run.runName,
      metrics: Object.fromEntries(Object.entries(agg).map(([k, v]) => [k, Number(v.mean.toFixed(4))])),
    };
    writeFileSync(BASELINES_PATH, `${JSON.stringify(baselines, null, 2)}\n`);
    console.log(`   baseline saved → ${path.relative(process.cwd(), BASELINES_PATH)}`);
  } else if (!dryRun && baseline && deltas.some((d) => d.delta !== null && d.delta < -0.05)) {
    console.log("   ⚠ regression vs baseline (>0.05 drop on at least one metric)");
    process.exitCode = 1;
  }
}

/** The eval user is synthetic, so its metering/analytics side-writes would
 *  trip `test:db-residue` (no user row, no tombstone). Costs live in the
 *  scoreboard + Langfuse traces; the DB rows have no consumer — wipe them
 *  (the shared ONE-list sweep, docs/operations/test-db-hygiene.md). */
async function wipeFootprint(): Promise<void> {
  if (!process.env.DATABASE_URL) return;
  try {
    const pg = (await import("pg")).default;
    const { wipeUsers } = await import("../test-support.ts");
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    await wipeUsers(pool, [EVAL_USER_ID]);
    await pool.end();
  } catch (err) {
    console.error("footprint wipe failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

main()
  .then(async () => {
    await wipeFootprint();
    // onnxruntime / pg keep the loop alive; mirror test:evals' exit discipline.
    setTimeout(() => process.exit(process.exitCode ?? 0), 100);
  })
  .catch(async (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1; // synchronous, in case something exits before the timer
    await wipeFootprint();
    setTimeout(() => process.exit(1), 100);
  });
