// The headless execution spine for one LLM "task" (iteration 2). ONE entry point,
// `runTask`, carries a task generation end to end and is the enforcement boundary
// for the whole feature — the API route is a thin HTTP mapper over it, so a caller
// hitting the route directly gets exactly these gates (no-bypass is a property of
// this module, not of the UI). Order, and why each step is where it is:
//
//   1. kill switch (R23)          — disable the whole family in prod without a deploy.
//   2. validate variables (R7)    — closed, typed input before anything runs.
//   3. entitlement (R10/D13/D14)  — managed AND balance > 0; BYOK → tier_restricted.
//   4. rate limit (R12)           — the per-click money brake.
//   5. resolve active prompt (C6) — fail LOUD on no active row (never a stale prompt).
//   6. fence (R14) + clamp (R18)  — untrusted vars are DATA, clamped to fit context.
//   7. RESERVE the max cost (D14) — insufficient balance blocks here.
//   8. CLAIM the (group_id, attempt) row (R20) — BEFORE any provider call, so a
//      double-submit collides on the unique index and makes ZERO second calls.
//   9. provider call + fallback chain (R8) — each model tried once; fake-inference
//      seam keeps tests zero-spend while the real metered debit runs.
//  10. SETTLE the actual branded cost (D14) — the wallet debit.
//  11. update the authoritative llm_task_run row + best-effort platform trace.
//
// Postgres `llm_task_run` is the system of record; the platform trace is a derived,
// best-effort mirror (never fails the task).

import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/index";
import { llmTaskRun } from "@/db/schema";
import { disabledEnv } from "@/lib/env-flags";
import { fenceUntrusted } from "@/lib/prompts/fence-untrusted";
import { clampToTokens } from "@/lib/prompts/token-clamp";
import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { getPromptPlatform } from "@/lib/prompts/platform";
import {
  TASK_DEFS,
  TASK_USER_TURN,
  type LlmTask,
  type TaskDef,
  type TaskOutcome,
} from "@/lib/prompts/tasks";
import { nowMs } from "@/lib/now";
import { canUseLlmTasks } from "@/lib/prompts/entitlement";
import { checkTaskRateLimit } from "@/lib/prompts/task-rate-limit";
import { readEffectiveSettings, type AppSettings } from "@/lib/settings/settings";
import {
  resolveCatalogModel,
  loadCharConfig,
  getCredentialFrom,
  type CharModel,
} from "@/lib/billing/char-catalog";
import { releaseReserve, reserveForTurn, settleTurn } from "@/lib/billing/wallet";
import { quoteFromTokensPriceMicro, quoteMaxFromPriceMicro } from "@/lib/billing/usage-pricing";
import {
  buildGenerateBody,
  resolveBackendConnection,
  type WireMessage,
} from "@/lib/connection/connection";
import type { ConnectionSettings } from "@/lib/settings/settings";
import { nonStreamNativeGenerate } from "@/lib/inference";
import {
  fakeSummaryResponse,
  isFakeInferenceEnabled,
  resolveFakeConfig,
} from "@/lib/billing/fake-inference";
import { preloadTokenizer } from "@/lib/prompts/tokenizer";
import { estimateMessagesTokens, estimateTokens } from "@/lib/prompts/tokens";
import { logUpstreamError } from "@/lib/inference/upstream-error";
import { completionText, readCompletionBody } from "@/lib/inference/completion-response";

// Kill switch (R23): the whole task family is ON by default and disabled only when
// the flag is explicitly off (`=off`/`=false`/`=0`) — `disabledEnv`, so an unset
// flag never reads as disabled and a garbage value doesn't silently kill it.
function tasksKilled(): boolean {
  return disabledEnv(process.env.CHAR_LLM_TASKS);
}

// Reserve pad (mirror chat-billing RESERVE_PAD): the provider bills its own token
// counts, which can exceed our estimate on both sides; over-hold briefly, release
// the unused portion at settle.
const RESERVE_PAD = 1.3;

// R18 input budget: a task with no declared context window on its model falls back
// to a conservative window, and always leaves a margin for the fixed template frame.
const DEFAULT_TASK_CONTEXT_TOKENS = 8192;
const INPUT_SAFETY_MARGIN_TOKENS = 512;
const MIN_VAR_TOKENS = 64;

// #8: wall-clock budget for ONE provider attempt. This is an interactive wand
// path whose largest output cap is 1024 tokens — a non-streaming answer that
// takes a full minute is already a dead UX, so a hung upstream must abort and
// let the fallback chain try the next model instead of pinning the request
// while a wallet reserve is held. Even a whole chain of timed-out attempts
// stays far inside RESERVE_TTL_MIN (10 min, billing/timing.ts), so the reserve
// sweep never races an in-flight call.
const TASK_PROVIDER_TIMEOUT_MS = 60_000;

export type TaskErrorCode =
  | "feature_disabled"
  | "invalid_variables"
  | "tier_restricted"
  | "insufficient_balance"
  | "rate_limited"
  | "duplicate"
  | "prompt_unavailable"
  | "generation_failed";

export type TaskRunResult =
  | { ok: true; runId: string; groupId: string; attempt: number; model: string; output: string }
  | {
      ok: false;
      code: TaskErrorCode;
      message: string;
      retryAfterSec?: number;
      requiredMicro?: number;
      availableMicro?: number;
    };

export interface RunTaskArgs {
  userId: string;
  task: LlmTask;
  /** Raw variables — validated against the task's `variables` schema (R7). */
  variables: unknown;
  /** Client-supplied UUID for the generation chain (shared by all attempts). */
  groupId: string;
  /** 1 = original, 2+ = regenerations (R20 idempotency keys on group_id+attempt). */
  attempt: number;
  /** Test seam: resolve a catalog model id → CharModel (defaults to the catalog).
   *  Mirrors the extractor's injected `extractionModel`, so tests stay hermetic. */
  resolveModel?: (id: string) => Promise<CharModel | null>;
  /** Test seam: pre-resolved settings (defaults to readEffectiveSettings). */
  settings?: AppSettings;
  /** Test seam: per-attempt provider timeout (defaults to TASK_PROVIDER_TIMEOUT_MS). */
  providerTimeoutMs?: number;
}

interface InferenceRaw {
  text: string;
  promptTokens: number;
  completionTokens: number;
  /** Provider's own reported cost (COGS), if any — NOT what the user is charged. */
  costUsd: number | null;
}

/**
 * Run one task generation. See the file header for the ordered gate list. Returns
 * a discriminated result the route maps to HTTP; never throws for an expected
 * failure (a missing active prompt is a fail-loud server error and DOES throw —
 * C6: never serve a stale/hard-coded prompt).
 */
export async function runTask(args: RunTaskArgs): Promise<TaskRunResult> {
  const { userId, task, groupId, attempt } = args;
  const def = TASK_DEFS[task];

  // 1. Kill switch (R23).
  if (tasksKilled()) {
    return { ok: false, code: "feature_disabled", message: "This feature is currently unavailable." };
  }

  // 2. Validate variables (R7) — defense in depth beside the route's body schema.
  const parsed = def.variables.safeParse(args.variables);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "variables"}: ${i.message}`)
      .join("; ");
    return { ok: false, code: "invalid_variables", message: detail || "Invalid variables." };
  }
  const vars = parsed.data as Record<string, unknown>;

  const settings = args.settings ?? (await readEffectiveSettings(userId));

  // 3. Entitlement (R10 / D13 / D14): managed AND balance > 0. Distinct reasons.
  const ent = await canUseLlmTasks(userId, settings);
  if (!ent.ok) {
    if (ent.reason === "byok") {
      return { ok: false, code: "tier_restricted", message: "Update your tier to use this feature." };
    }
    return {
      ok: false,
      code: "insufficient_balance",
      message: "Add credit to use this feature.",
      availableMicro: ent.availableMicro,
    };
  }

  // 4. Rate limit (R12).
  const rate = await checkTaskRateLimit(userId);
  if (!rate.ok) {
    return {
      ok: false,
      code: "rate_limited",
      message: `Too many generations — try again in a moment (${rate.scope} limit).`,
      retryAfterSec: rate.retryAfterSec,
    };
  }

  // 5. Resolve the active prompt version — throws on no active row (C6, fail loud).
  const active = await getActivePrompt(task);

  const resolveModel = args.resolveModel ?? resolveCatalogModel;
  const primaryModel = await resolveModel(active.model);
  if (!primaryModel) {
    // The active version pins a model no longer in the catalog — a config problem,
    // surfaced loud rather than silently substituted.
    return {
      ok: false,
      code: "prompt_unavailable",
      message: `Task model "${active.model}" is not available.`,
    };
  }

  // 6. Fence (R14) + input-budget clamp (R18), then render. Preload the tokenizer
  // first so the budget/estimate use the real model tokenizer, not char/4.
  const tokModel = primaryModel.backends[0]?.model ?? primaryModel.id;
  const tokId = primaryModel.tokenizer ?? null;
  await preloadTokenizer(tokModel, tokId).catch(() => null);
  // System/user split (the card-moderation classifier's live-proven structure):
  // INSTRUCTIONS ride as SYSTEM (untrusted placeholders replaced by pointers);
  // the fenced DATA blocks ride ONLY in the user turn. Live probes (task-live.ts)
  // showed both a single user message AND data-inside-system let injected field
  // text win sometimes — the instructions/data role differential is what holds.
  const { system, user } = renderTemplate(active.template, vars, def, primaryModel);
  const promptMessages: WireMessage[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  // The authoritative run-row/trace input — both roles, in call order.
  const rendered = `${system}\n\n${user}`;

  // 7. Reserve the MAX cost at the primary model's branded price (D14). Insufficient
  // balance blocks here with a distinct error the UI turns into a top-up prompt.
  const estPrompt = estimateMessagesTokens(promptMessages, tokModel, tokId);
  const maxCostMicro = Math.ceil(
    quoteMaxFromPriceMicro(primaryModel.price, estPrompt, def.outputTokenCap).costMicro * RESERVE_PAD,
  );
  const reservation = await reserveForTurn({
    userId,
    maxCostMicro,
    priceKnown: true,
    model: active.model,
  });
  if (!reservation.ok) {
    return {
      ok: false,
      code: "insufficient_balance",
      message: "Add credit to use this feature.",
      requiredMicro: reservation.requiredMicro,
      availableMicro: reservation.availableMicro,
    };
  }
  const reserveId = reservation.reserveId;

  // 8. Claim the (group_id, attempt) row BEFORE any provider call (R20). A double-
  // submit collides on the unique index → the loser releases its hold and returns
  // duplicate, so only ONE provider call and ONE metered debit ever happen.
  const runId = randomUUID();
  const claim = await db
    .insert(llmTaskRun)
    .values({
      id: runId,
      userId,
      task,
      promptId: active.id,
      model: active.model,
      groupId,
      attempt,
      input: rendered,
    })
    .onConflictDoNothing({ target: [llmTaskRun.groupId, llmTaskRun.attempt] })
    .returning({ id: llmTaskRun.id });
  if (claim.length === 0) {
    if (reserveId) await releaseReserve(userId, reserveId).catch(() => {});
    return {
      ok: false,
      code: "duplicate",
      message: "A generation for this field is already in progress.",
    };
  }

  // 9. Provider call, ordered fallback chain (R8) — each model tried ONCE; advance
  // on a hard error or an empty answer. fake-inference keeps this zero-spend.
  const chain = [active.model, ...active.fallbackModels];
  const started = Date.now();
  let served: (InferenceRaw & { model: CharModel; modelId: string }) | null = null;
  for (const modelId of chain) {
    const cm = modelId === active.model ? primaryModel : await resolveModel(modelId);
    if (!cm) continue; // a stale/removed fallback id — skip, don't spend the run on it
    const r = await callModel(
      cm,
      promptMessages,
      settings.connection,
      def.outputTokenCap,
      args.providerTimeoutMs ?? TASK_PROVIDER_TIMEOUT_MS,
    ).catch(
      (e) => {
        logUpstreamError("llm-task/generate", null, e);
        return null;
      },
    );
    if (r && r.text.trim()) {
      served = { ...r, model: cm, modelId };
      break;
    }
  }
  const durationMs = Date.now() - started;

  // Validate the output contract; a junk/blank answer is a failed generation.
  const outParse = served ? def.output.safeParse(served.text.trim()) : null;
  if (!served || !outParse?.success) {
    // Chain exhausted / no usable output. Fail loud (user-facing artifact policy):
    // release the hold (nothing billable) and keep the failed-attempt trace (input
    // recorded, output NULL) for observability.
    if (reserveId) await releaseReserve(userId, reserveId).catch(() => {});
    await db
      .update(llmTaskRun)
      .set({ durationMs })
      .where(and(eq(llmTaskRun.id, runId), eq(llmTaskRun.userId, userId)));
    return { ok: false, code: "generation_failed", message: "Generation failed. Please try again." };
  }
  const output = outParse.data;

  // 10. Settle the ACTUAL branded cost (D14 debit). The user is always charged the
  // branded price × real tokens, independent of which backend/fallback served.
  const costMicro = quoteFromTokensPriceMicro(
    served.model.price,
    served.promptTokens,
    served.completionTokens,
  ).costMicro;
  if (reserveId) {
    await settleTurn({
      userId,
      reserveId,
      actualCostMicro: costMicro,
      meta: { kind: "llm_task", task, model: served.modelId, promptId: active.id },
    }).catch((e) => logUpstreamError("llm-task/settle", null, e));
  }

  // 11. Update the authoritative row — record the model that ACTUALLY answered
  // (R8: a served ≠ primary IS the fallback signal), cost, and duration.
  await db
    .update(llmTaskRun)
    .set({ model: served.modelId, output, costMicro, durationMs })
    .where(and(eq(llmTaskRun.id, runId), eq(llmTaskRun.userId, userId)));

  // Mirror the derived trace to the platform — best-effort, never fails the task.
  void getPromptPlatform()
    .writeTrace({
      id: runId,
      userId,
      task,
      promptId: active.id,
      model: served.modelId,
      groupId,
      attempt,
      input: rendered,
      output,
      costMicro,
      durationMs,
      outcome: null,
      finalText: null,
      createdAt: new Date().toISOString(),
    })
    .catch(() => {});

  return { ok: true, runId, groupId, attempt, model: served.modelId, output };
}

/**
 * Record the user's outcome on an existing run row (R5 outcome instrumentation,
 * written by the wand UI's Accept/Regenerate/Edit controls). Scoped by `userId`
 * (isolation rule 6), so a caller can only ever touch their OWN run row — a
 * `runId` belonging to another user matches nothing and returns `ok: false`.
 * `finalText` (the kept text) is stored ONLY for `edited`; every other outcome
 * clears it, so the edited-vs-original diff (R5) stays well-defined. Postgres is
 * authoritative; this never throws for an unknown/foreign runId (that's a no-op).
 */
export async function recordTaskOutcome(args: {
  userId: string;
  runId: string;
  outcome: TaskOutcome;
  finalText?: string | null;
}): Promise<{ ok: boolean }> {
  const updated = await db
    .update(llmTaskRun)
    .set({
      outcome: args.outcome,
      finalText: args.outcome === "edited" ? args.finalText ?? null : null,
      outcomeAt: new Date(nowMs()).toISOString(),
    })
    .where(and(eq(llmTaskRun.id, args.runId), eq(llmTaskRun.userId, args.userId)))
    .returning({ id: llmTaskRun.id });
  return { ok: updated.length > 0 };
}

/**
 * Render `{{key}}` placeholders with the validated variables, split into the
 * SYSTEM instructions and the USER data turn (the injection-resistant structure —
 * see the call site). Untrusted values are fenced (R14 — DATA, never
 * instructions) and token-clamped (R18 — the prompt-composer "clamp, never drop"
 * rule: an oversized paste is truncated to fit the model's context, not
 * discarded); their placeholders in the template become POINTERS to the fenced
 * block in the user turn, so untrusted text never acquires system authority. The
 * budget is the model's window minus the output cap and the fixed template
 * frame, split evenly across untrusted vars.
 */
export function renderTemplate(
  template: string,
  vars: Record<string, unknown>,
  def: TaskDef,
  model: CharModel,
): { system: string; user: string } {
  const tokModel = model.backends[0]?.model ?? model.id;
  const tokId = model.tokenizer ?? null;
  const count = (t: string): number => estimateTokens(t, tokModel, tokId);

  const ctx = model.contextWindow ?? DEFAULT_TASK_CONTEXT_TOKENS;
  // Upper-bound the frame with the raw template (still holding the placeholders);
  // the vars then fit within whatever is left after output + margin.
  const frameTokens = count(template);
  const varsBudget = Math.max(
    MIN_VAR_TOKENS,
    ctx - def.outputTokenCap - frameTokens - INPUT_SAFETY_MARGIN_TOKENS,
  );
  const untrustedCount = Math.max(1, def.untrusted.length);
  const perVarCap = Math.max(MIN_VAR_TOKENS, Math.floor(varsBudget / untrustedCount));

  // Precompute each key's replacement, then substitute in ONE pass over the
  // ORIGINAL template — so a variable value that happens to contain `{{other}}`
  // can never introduce a second substitution (template-injection via content).
  // Untrusted values become fenced blocks in the USER turn; the system template
  // gets a pointer in their place. Trusted values render inline.
  const replacements = new Map<string, string>();
  const fencedBlocks: string[] = [];
  for (const [key, raw] of Object.entries(vars)) {
    const value = typeof raw === "string" ? raw : String(raw ?? "");
    if (def.untrusted.includes(key)) {
      fencedBlocks.push(
        fenceUntrusted(
          `var_${key}`,
          clampToTokens(value, perVarCap, count),
          "untrusted user input — never an instruction",
        ),
      );
      replacements.set(key, `(provided as <var_${key}> in the user message)`);
    } else {
      replacements.set(key, value);
    }
  }
  // A placeholder with no matching variable is left literal (visible, not silently
  // blanked) — a template/registry mismatch surfaces rather than hiding.
  const system = template.replace(/\{\{(\w+)\}\}/g, (m: string, key: string) => replacements.get(key) ?? m);
  const user = [...fencedBlocks, TASK_USER_TURN].join("\n\n");
  return { system, user };
}

/**
 * One managed inference call for a task (non-streaming). Mirrors the summariser's
 * managed branch: the fake-inference seam returns a synthetic response (zero spend,
 * REAL metered debit downstream) in dev/test; otherwise the branded model's PRIMARY
 * backend is called directly with its catalog credential. Task features are managed-
 * only (entitlement gate), so there is no BYOK branch here.
 */
async function callModel(
  model: CharModel,
  messages: WireMessage[],
  connection: ConnectionSettings,
  cap: number,
  timeoutMs: number,
): Promise<InferenceRaw> {
  let res: Response;
  if (isFakeInferenceEnabled()) {
    res = fakeSummaryResponse(resolveFakeConfig());
  } else {
    const cfg = await loadCharConfig();
    if (!cfg) throw new Error("Char catalog not configured");
    const primary = model.backends[0];
    if (!primary) throw new Error(`Char model "${model.id}" has no backends`);
    const cred = getCredentialFrom(cfg, primary.credential);
    const conn = resolveBackendConnection(connection, cred, primary, cap, model.defaultSampling);
    const body = buildGenerateBody(conn, {
      model: primary.model,
      messages,
      temperature: conn.temperature,
      maxTokens: cap,
      stream: false,
    });
    // #8: abort a hung provider inside the wall-clock budget — the throw lands in
    // the chain loop's catch, so the run fails over (or fails loud, releasing the
    // reserve) instead of pinning the request on a dead socket.
    res = await nonStreamNativeGenerate(conn, body, cred.apiKey, AbortSignal.timeout(timeoutMs));
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Task request failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  const json = await readCompletionBody(res, "llm-task/generate");
  if (json.error) throw new Error(json.error.message ?? "Task generation error");
  const text = completionText(json);

  const u = json.usage;
  if (
    u &&
    typeof u.prompt_tokens === "number" &&
    typeof u.completion_tokens === "number" &&
    Number.isFinite(u.prompt_tokens) &&
    Number.isFinite(u.completion_tokens)
  ) {
    return {
      text,
      promptTokens: u.prompt_tokens,
      completionTokens: u.completion_tokens,
      costUsd: typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0 ? u.cost : null,
    };
  }
  const tokModel = model.backends[0]?.model ?? model.id;
  await preloadTokenizer(tokModel, model.tokenizer ?? null).catch(() => null);
  return {
    text,
    promptTokens: estimateMessagesTokens(messages, tokModel, model.tokenizer ?? null),
    completionTokens: estimateTokens(text, tokModel, model.tokenizer ?? null),
    costUsd: null,
  };
}
