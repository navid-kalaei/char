// Flow playground (slice 2) — run a real multi-stage pipeline end-to-end on
// SAVED prompt versions, twice: a BASELINE arm on each task's ACTIVE version
// and an EDITED arm on its LATEST version, same inputs, so an admin sees how a
// prompt edit to one stage propagates into the stages after it.
//
// Every LLM stage executes through runPlaygroundTest — inheriting the slice-1
// money rules (dedicated CHAR_PROMPT_TEST_API_KEY, usage marked
// task='prompt_playground', platform traces) AND writing the
// llm_prompt_test_run row that the activation gate feeds on, so one passing
// flow run unlocks activation for every stage it exercised.
//
// The production orchestrators (creator-build runBuild, studio deriveAssistant)
// are deliberately NOT reused: they entangle wallet/lease/session persistence,
// and the actual sequencing is tiny — re-implemented here over the playground.
// The one call the playground can't make is the IMAGE RENDER: renderImage()
// (bytes only, no rows) runs on the image-catalog credential — there is no
// test-key concept for the image provider — so rendering is a per-run opt-in
// whose real cost is recorded and shown.

import { and, desc, eq, sql as dsql } from "drizzle-orm";
import { db } from "@/db/index";
import { llmFlowRun, llmPrompt } from "@/db/schema";
import { studioTurnResultSchema, type LlmTask } from "@/lib/prompts/tasks";
import { runPlaygroundTest, type PlaygroundResult } from "@/lib/prompts/playground";
import { traceGeneration } from "@/lib/prompts/platform";
import { checkTaskRateLimit } from "@/lib/prompts/task-rate-limit";
import {
  blueprintDriftWarnings,
  creatorBlueprintResultSchema,
  type CreatorBlueprintResult,
} from "@/lib/characters/creator-schema";
import { tierStyleLines, type StudioTier } from "@/lib/studio/models";
import { resolveImageModel, imageCredentialKey, type ImageModel } from "@/lib/images/image-catalog";
import { renderImage, GENERATION_TIMEOUT_MS } from "@/lib/images/render";
import { MASTER_CONTENT_TYPE } from "@/lib/images/blobs";
import { imageMimeOf } from "@/lib/images/mime";
import { renderDims } from "@/lib/images/generate";
import { acquireImageSlot } from "@/lib/images/concurrency";
import { recordInternalTaskUsage } from "@/lib/billing/usage-log";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { redactSecrets } from "@/lib/inference/upstream-error";
import { reportError } from "@/lib/report-error";
import type { CharModel } from "@/lib/billing/char-catalog";
import {
  FlowArmSchema,
  flowInputsSchema,
  flowStagePlan,
  type FlowArm,
  type FlowInputs,
  type FlowKind,
  type FlowRunView,
  type FlowStage,
} from "@/lib/validators";
import { z } from "zod";

// ── Public shapes: declared ONCE in lib/validators.ts (rule 11) ──────────────
// flowInputsSchema, FlowInputs, IMAGE_CHAIN_SOURCE_TASKS and the stage plan
// (flowStagePlan) live THERE — the UI renders pending stages from the same
// declaration this executor runs.
export { flowInputsSchema, IMAGE_CHAIN_SOURCE_TASKS, type FlowInputs } from "@/lib/validators";

/** A run left 'running' past this is treated as failed-stale by every read —
 *  the detached executor died with it (no lease/retry machinery on purpose). */
export const FLOW_STALE_MS = 15 * 60_000;

export type FlowArmKind = FlowArm["arm"];

export type StartFlowOutcome =
  | { ok: true; runId: string }
  | { ok: false; code: "rate_limited" | "already_running" | "no_versions"; message: string; retryAfterSec?: number };

// ── Version resolution ───────────────────────────────────────────────────────

interface VersionPick {
  promptId: string;
  version: number;
  template: string;
  model: string;
}

/** Active + latest saved version for one task, straight from llm_prompt (NOT
 *  getActivePrompt — its cache/seed semantics aren't needed and `latest` has
 *  no resolver). Missing active (impossible in a seeded env) surfaces as a
 *  failed stage rather than a crashed run. */
async function versionPair(task: LlmTask): Promise<{ active: VersionPick | null; latest: VersionPick | null }> {
  const rows = await db
    .select({
      id: llmPrompt.id,
      version: llmPrompt.version,
      template: llmPrompt.template,
      model: llmPrompt.model,
      active: llmPrompt.active,
    })
    .from(llmPrompt)
    .where(and(eq(llmPrompt.task, task), eq(llmPrompt.variant, "default")))
    .orderBy(desc(llmPrompt.version));
  const toPick = (r: (typeof rows)[number]): VersionPick => ({
    promptId: r.id,
    version: r.version,
    template: r.template,
    model: r.model,
  });
  const activeRow = rows.find((r) => r.active);
  const latestRow = rows[0];
  return { active: activeRow ? toPick(activeRow) : null, latest: latestRow ? toPick(latestRow) : null };
}

/** The distinct tasks a flow exercises (order = display order), derived from
 *  the ONE stage plan in lib/validators.ts. */
export function flowTasks(inputs: FlowInputs): LlmTask[] {
  return [...new Set(flowStagePlan(inputs).map((s) => s.task))];
}

// ── Run lifecycle ────────────────────────────────────────────────────────────

export interface StartFlowArgs {
  inputs: FlowInputs;
  adminUserId: string;
  /** Test seam — threaded into every stage's runPlaygroundTest. */
  resolveModel?: (id: string) => Promise<CharModel | null>;
  /** Test seam: run the executor inline instead of detached (deterministic). */
  awaitCompletion?: boolean;
}

export async function startFlowRun(args: StartFlowArgs): Promise<StartFlowOutcome> {
  // One rate check for the whole multi-call run; stage calls skip theirs.
  const rate = await checkTaskRateLimit(args.adminUserId);
  if (!rate.ok) {
    return {
      ok: false,
      code: "rate_limited",
      message: `Too many runs — try again in a moment (${rate.scope} limit).`,
      retryAfterSec: rate.retryAfterSec,
    };
  }

  // One flow run at a time per admin — a run is many provider calls.
  const running = await db
    .select({ id: llmFlowRun.id })
    .from(llmFlowRun)
    .where(
      and(
        eq(llmFlowRun.createdBy, args.adminUserId),
        eq(llmFlowRun.status, "running"),
        dsql`created_at > now() - interval '${dsql.raw(String(FLOW_STALE_MS / 1000))} seconds'`,
      ),
    )
    .limit(1);
  if (running.length > 0) {
    return { ok: false, code: "already_running", message: "A flow run is already in progress — wait for it to finish." };
  }

  const tasks = flowTasks(args.inputs);
  const pairs = new Map<LlmTask, Awaited<ReturnType<typeof versionPair>>>();
  for (const t of tasks) pairs.set(t, await versionPair(t));
  if ([...pairs.values()].every((p) => !p.active && !p.latest)) {
    return { ok: false, code: "no_versions", message: "No saved prompt versions exist for this flow's tasks." };
  }

  const [row] = await db
    .insert(llmFlowRun)
    .values({ flow: args.inputs.flow, inputs: args.inputs, createdBy: args.adminUserId })
    .returning({ id: llmFlowRun.id });
  if (!row) return { ok: false, code: "no_versions", message: "Could not create the run." };

  const exec = executeFlowRun(row.id, args, pairs).catch((err: unknown) => {
    reportError("flow-playground", err, { runId: row.id });
    return db
      .update(llmFlowRun)
      .set({
        status: "failed",
        failure: redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 2000),
        updatedAt: dsql`now()`,
      })
      .where(eq(llmFlowRun.id, row.id))
      .then(() => undefined)
      .catch(() => undefined);
  });
  // Detached by default (the cast-route kick pattern); awaited in tests.
  if (args.awaitCompletion) await exec;
  else void exec;

  return { ok: true, runId: row.id };
}

// ── Execution ────────────────────────────────────────────────────────────────

async function executeFlowRun(
  runId: string,
  args: StartFlowArgs,
  pairs: Map<LlmTask, { active: VersionPick | null; latest: VersionPick | null }>,
): Promise<void> {
  // Edited arm = latest version per task. When NO task's latest differs from
  // its active, both arms would be identical — run the edited arm only.
  const anyDraftDiffers = [...pairs.values()].some(
    (p) => p.latest && (!p.active || p.latest.promptId !== p.active.promptId),
  );
  const armKinds: FlowArmKind[] = anyDraftDiffers ? ["baseline", "edited"] : ["edited"];

  const arms: FlowArm[] = armKinds.map((arm) => ({ arm, stages: [], driftWarnings: [] }));
  const flush = async (): Promise<void> => {
    await db
      .update(llmFlowRun)
      .set({ arms: arms, updatedAt: dsql`now()` })
      .where(eq(llmFlowRun.id, runId));
  };

  await Promise.all(
    arms.map((armState) =>
      runArm({
        runId,
        arm: armState,
        inputs: args.inputs,
        adminUserId: args.adminUserId,
        resolveModel: args.resolveModel,
        pick: (task) => {
          const p = pairs.get(task);
          return armState.arm === "baseline" ? (p?.active ?? null) : (p?.latest ?? null);
        },
        flush,
      }),
    ),
  );

  await db
    .update(llmFlowRun)
    .set({ arms: arms, status: "done", updatedAt: dsql`now()` })
    .where(eq(llmFlowRun.id, runId));
}

interface ArmCtx {
  runId: string;
  arm: FlowArm;
  inputs: FlowInputs;
  adminUserId: string;
  resolveModel?: (id: string) => Promise<CharModel | null>;
  pick: (task: LlmTask) => VersionPick | null;
  flush: () => Promise<void>;
}

function skippedStage(task: LlmTask, reason: string): FlowStage {
  return {
    task,
    promptId: null,
    version: null,
    model: null,
    passed: false,
    issues: [],
    output: null,
    costMicro: null,
    durationMs: null,
    provider: null,
    servedModel: null,
    promptTokens: null,
    completionTokens: null,
    skipped: reason,
    imageDataUrl: null,
  };
}

function resultStage(task: LlmTask, pick: VersionPick, r: PlaygroundResult): FlowStage {
  return {
    task,
    promptId: pick.promptId,
    version: pick.version,
    model: pick.model,
    passed: r.passed,
    issues: r.issues,
    output: r.output,
    costMicro: r.costMicro,
    durationMs: r.durationMs,
    provider: r.provider,
    servedModel: r.servedModel,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    skipped: null,
    imageDataUrl: null,
  };
}

/** One stage: resolve the arm's version, run it through the playground, record
 *  the FlowStage, flush progress. Returns the stage (never throws). */
async function runStage(
  ctx: ArmCtx,
  task: LlmTask,
  variables: Record<string, string>,
  image?: { bytes: Uint8Array; mediaType: `image/${string}` },
): Promise<FlowStage> {
  const pick = ctx.pick(task);
  let stage: FlowStage;
  if (!pick) {
    stage = skippedStage(task, `no ${ctx.arm.arm === "baseline" ? "active" : "saved"} version for ${task}`);
  } else {
    const out = await runPlaygroundTest({
      task,
      template: pick.template,
      model: pick.model,
      variables,
      image,
      adminUserId: ctx.adminUserId,
      resolveModel: ctx.resolveModel,
      skipRateLimit: true,
      flowId: ctx.runId,
      flowName: "flow_playground",
    });
    stage = out.ok
      ? resultStage(task, pick, out.result)
      : { ...skippedStage(task, ""), promptId: pick.promptId, version: pick.version, model: pick.model, skipped: null, issues: [out.message] };
  }
  ctx.arm.stages.push(stage);
  await ctx.flush();
  return stage;
}

async function runArm(ctx: ArmCtx): Promise<void> {
  switch (ctx.inputs.flow) {
    case "creator_build":
      return runCreatorArm(ctx, ctx.inputs);
    case "image_chain":
      return runImageArm(ctx, ctx.inputs);
    case "studio_conversation":
      return runStudioArm(ctx, ctx.inputs);
  }
}

// ── Flow: creator build (blueprint → parallel expansions) ────────────────────

async function runCreatorArm(
  ctx: ArmCtx,
  inputs: Extract<FlowInputs, { flow: "creator_build" }>,
): Promise<void> {
  const bpStage = await runStage(ctx, "creator_build_blueprint", {
    idea: inputs.idea,
    concept: inputs.concept,
  });

  let blueprint: CreatorBlueprintResult | null = null;
  if (bpStage.passed && bpStage.output) {
    try {
      const parsed = creatorBlueprintResultSchema.safeParse(JSON.parse(bpStage.output));
      if (parsed.success) blueprint = parsed.data;
    } catch {
      /* invalid JSON — handled below */
    }
  }
  const downstream: LlmTask[] = [
    "creator_build_profile",
    "creator_build_opening",
    "creator_build_greetings",
    "creator_build_dialogue",
    "creator_build_lore_entries",
  ];
  if (!blueprint) {
    for (const t of downstream) {
      ctx.arm.stages.push(skippedStage(t, "blueprint stage produced no usable blueprint"));
    }
    await ctx.flush();
    return;
  }

  // The production wave's exact variable shapes (creator-build.ts:1463-1601).
  const bp = JSON.stringify(blueprint);
  const angle = (i: number): string => blueprint.opening_angles[i] ?? "";
  const [profile, opening] = await Promise.all([
    runStage(ctx, "creator_build_profile", { blueprint: bp }),
    runStage(ctx, "creator_build_opening", { blueprint: bp, angle_main: angle(0) }),
    runStage(ctx, "creator_build_greetings", {
      blueprint: bp,
      angle_main: angle(0),
      angle_alt1: angle(1),
      angle_alt2: angle(2),
    }),
    runStage(ctx, "creator_build_dialogue", { blueprint: bp }),
    runStage(ctx, "creator_build_lore_entries", { blueprint: bp }),
  ]);

  // The wave completes in arbitrary order; normalize to the flow's canonical
  // order so stage i lines up with stage i across arms in the comparison view.
  const order = new Map(flowTasks(inputs).map((t, i) => [t as string, i]));
  ctx.arm.stages.sort((a, b) => (order.get(a.task) ?? 99) - (order.get(b.task) ?? 99));

  // Cross-stage consistency judge: proper nouns in the produced card that
  // NEARLY match a pinned one (the drift class the blueprint design prevents).
  const cardText = [profile.output, opening.output].filter(Boolean).join("\n");
  if (cardText) ctx.arm.driftWarnings = blueprintDriftWarnings(blueprint, cardText);
  await ctx.flush();
}

// ── Flow: image chain (derive → render → screen) ─────────────────────────────

/** Screen budget mirror of images/screen.ts; the render's own budget is
 *  GENERATION_TIMEOUT_MS inside renderImage. */
async function renderTestImage(
  model: ImageModel,
  prompt: string,
): Promise<{ bytes: Uint8Array; costMicro: number }> {
  const release = acquireImageSlot();
  if (!release) throw new Error("image render capacity is busy — try again shortly");
  try {
    const dims = renderDims(model.backend.params, undefined);
    const bytes = await renderImage(
      model.backend,
      await imageCredentialKey(model),
      {
        checkpoint: model.backend.checkpoint,
        prompt: [model.qualityPrefix, prompt].filter(Boolean).join(", "),
        negative: model.negativeDefault ?? "",
        width: dims.width,
        height: dims.height,
        steps: model.backend.params.steps,
        guidance: model.backend.params.guidance,
        sampler: model.backend.params.sampler,
        seed: -1,
      },
      GENERATION_TIMEOUT_MS,
    );
    return { bytes, costMicro: model.costMicroPerImage ?? 0 };
  } finally {
    release();
  }
}

async function runImageArm(
  ctx: ArmCtx,
  inputs: Extract<FlowInputs, { flow: "image_chain" }>,
): Promise<void> {
  const derive = await runStage(ctx, inputs.sourceTask, inputs.variables);
  if (!derive.passed || !derive.output) {
    ctx.arm.stages.push(skippedStage("image_screen", "no derived prompt to render/screen"));
    await ctx.flush();
    return;
  }

  if (!inputs.render) {
    ctx.arm.stages.push(skippedStage("image_screen", "render disabled for this run — nothing to screen"));
    await ctx.flush();
    return;
  }

  const imageModel = await resolveImageModel(inputs.imageModelId);
  if (!imageModel) {
    ctx.arm.stages.push(skippedStage("image_screen", `image model "${inputs.imageModelId}" is not in the catalog`));
    await ctx.flush();
    return;
  }
  let rendered: { bytes: Uint8Array; costMicro: number };
  try {
    rendered = await renderTestImage(imageModel, derive.output);
  } catch (err) {
    ctx.arm.stages.push(
      skippedStage(
        "image_screen",
        `render failed: ${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 300)}`,
      ),
    );
    await ctx.flush();
    return;
  }
  // The render is REAL image-provider spend (catalog credential — no test-key
  // seam exists for it): record it under the playground marker so analytics
  // and the platform-COGS watch both see it — and mirror it to the trace
  // platform like every other provider call (the langfuse-tests coverage
  // guard; generate.ts's image_render is the shape precedent).
  traceGeneration({
    private: false,
    userId: ctx.adminUserId,
    task: "image_render",
    model: imageModel.id,
    input: derive.output,
    output: null,
    costMicro: rendered.costMicro > 0 ? rendered.costMicro : null,
    metadata: { flowRunId: ctx.runId, playground: true },
  });
  recordInternalTaskUsage({
    kind: "task",
    userId: ctx.adminUserId,
    model: `image:${imageModel.id}`,
    realModel: imageModel.backend.checkpoint,
    task: "prompt_playground",
    promptTokens: 0,
    completionTokens: 0,
    hasProviderUsage: false,
    costUsd: rendered.costMicro > 0 ? rendered.costMicro / MICRO_PER_USD : null,
  });

  // The provider's bytes as they are (a raw render here, not a stored master),
  // labelled by sniff — never a fixed PNG.
  const renderedMime = imageMimeOf(rendered.bytes) ?? MASTER_CONTENT_TYPE;
  const screen = await runStage(
    ctx,
    "image_screen",
    { prompt: derive.output, hint_tag: imageModel.hintTag },
    { bytes: rendered.bytes, mediaType: renderedMime },
  );
  screen.imageDataUrl = `data:${renderedMime};base64,${Buffer.from(rendered.bytes).toString("base64")}`;
  screen.costMicro = (screen.costMicro ?? 0) + rendered.costMicro;
  await ctx.flush();
}

// ── Flow: studio conversation (scripted turns, threaded history) ─────────────

async function runStudioArm(
  ctx: ArmCtx,
  inputs: Extract<FlowInputs, { flow: "studio_conversation" }>,
): Promise<void> {
  const characterSheet = `Name: ${inputs.name}\n\nDescription:\n${inputs.description}`.slice(0, 50_000);
  const styles = (await tierStyleLines(inputs.tier)) || "default — prose";

  // Threaded state, mirroring production semantics (turns.ts): history is
  // "User:"/"Assistant:" lines oldest-first; strikes = consecutive TRAILING
  // content-declines.
  const historyLines: string[] = [];
  let strikes = 0;
  for (const [i, message] of inputs.messages.entries()) {
    const stage = await runStage(ctx, "studio_turn", {
      message,
      history: historyLines.join("\n"),
      character_sheet: characterSheet,
      strikes: String(strikes),
      styles,
      reference: "(none)",
    });
    if (!stage.passed || !stage.output) {
      for (let rest = i + 1; rest < inputs.messages.length; rest++) {
        ctx.arm.stages.push(skippedStage("studio_turn", "a prior turn failed — conversation stopped"));
      }
      await ctx.flush();
      return;
    }
    const parsed = studioTurnResultSchema.safeParse(JSON.parse(stage.output));
    if (!parsed.success) return; // unreachable: stage.passed implies the contract held
    historyLines.push(`User: ${message}`);
    if (parsed.data.reply) historyLines.push(`Assistant: ${parsed.data.reply}`);
    strikes = parsed.data.decline === "content" ? strikes + 1 : 0;
  }
}

// ── Reads ────────────────────────────────────────────────────────────────────

const armsReadSchema = z.array(FlowArmSchema);

function toView(row: typeof llmFlowRun.$inferSelect): FlowRunView {
  // DB-readback boundary (rule 4): arms is jsonb written only by this module,
  // but a malformed blob must fail loud, not leak `unknown` shapes to the UI.
  const arms = armsReadSchema.parse(row.arms);
  const stale =
    row.status === "running" && Date.now() - new Date(row.updatedAt).getTime() > FLOW_STALE_MS;
  return {
    id: row.id,
    flow: row.flow as FlowKind,
    // Stored jsonb is always the route parse's output; re-parse so the UI can
    // rebuild the stage plan from typed inputs (rule 4 — fail loud, not `as`).
    inputs: flowInputsSchema.parse(row.inputs),
    status: stale ? "failed" : row.status,
    arms,
    failure: stale ? "run went stale (the server stopped mid-run)" : row.failure,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function getFlowRun(id: string): Promise<FlowRunView | null> {
  const [row] = await db.select().from(llmFlowRun).where(eq(llmFlowRun.id, id)).limit(1);
  return row ? toView(row) : null;
}

export async function listFlowRuns(limit = 20): Promise<FlowRunView[]> {
  const rows = await db
    .select()
    .from(llmFlowRun)
    .orderBy(desc(llmFlowRun.createdAt))
    .limit(Math.min(Math.max(1, limit), 50));
  return rows.map(toView);
}
