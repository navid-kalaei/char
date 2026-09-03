// The /admin/prompts data + write layer (iteration 4) — read views for the
// "which version is winning" list and the version-detail page, plus the two
// privileged mutations: append a new draft version (never an UPDATE of a prior
// row) and activate/roll back a version (an advisory-locked flag flip that also
// writes the R16 audit trail). Mirrors the char-catalog Phase-2 admin functions:
// every mutation re-validates server-side and fails LOUD (throws a message the
// route turns into a 400), the caller re-renders from the returned fresh view.
//
// Postgres `llm_prompt` is authoritative and append-only; activation is the only
// state that changes on an existing row, and the partial unique index
// (`UNIQUE(task, variant) WHERE active`) — not app code — is what forbids two
// active versions.

import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/index";
import { llmPrompt, llmPromptAudit, llmTaskRun } from "@/db/schema";
import {
  TASK_DEFS,
  assertLlmTask,
  fallbackModelsSchema,
  type LlmTask,
  type TaskFailureCode,
  type TaskOutcome,
  type PromptAuditAction,
} from "@/lib/prompts/tasks";
import { reloadPrompts } from "@/lib/prompts/prompt-store";
import { hasPassingTestRun } from "@/lib/prompts/playground";
import { loadCharConfig } from "@/lib/billing/char-catalog";

const DEFAULT_VARIANT = "default";

/** R8 chain cap — a misconfigured version can't burn a long chain of metered calls
 *  per run. Single-sourced here; the editor and the save validator both use it. */
export const MAX_FALLBACK_CHAIN = 3;

// ── declared-variable introspection (R7/R17) ────────────────────────────────

/** The task's declared render variables (from its zod schema) — shown in the
 *  editor and the compatibility gate. Reads the ZodObject shape; a non-object
 *  schema (none today) yields no keys. */
export function declaredVariables(task: LlmTask): { key: string; optional: boolean }[] {
  const schema = TASK_DEFS[task].variables;
  if (!(schema instanceof z.ZodObject)) return [];
  const shape = schema.shape as Record<string, z.ZodTypeAny>;
  return Object.entries(shape).map(([key, s]) => ({ key, optional: s.isOptional() }));
}

/** `{{placeholder}}` names used in a template. */
function templatePlaceholders(template: string): string[] {
  return [...template.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] ?? "");
}

/** Chat-time CARD macros — template prose legitimately instructs the model to
 *  EMIT these literally ("address the reader as {{user}}"), and the renderer
 *  never substitutes them (see the NOTE above the character-field family in
 *  tasks.ts). Without this exemption R17 locked admins out of ever re-saving
 *  the seeded creator_build_voice/story (and wand) templates. */
const CHAT_TIME_MACROS = new Set(["user", "char"]);

/** R17 compatibility check: every placeholder the template uses must be a declared
 *  variable — else it would render literally (a broken prompt). Returns the unknown
 *  placeholders (empty = compatible). Run on BOTH save and activate, so a draft
 *  saved before a variables-schema deploy can't be activated into garbage. */
export function incompatiblePlaceholders(task: LlmTask, template: string): string[] {
  const declared = new Set(declaredVariables(task).map((v) => v.key));
  return [...new Set(templatePlaceholders(template))].filter(
    (p) => !declared.has(p) && !CHAT_TIME_MACROS.has(p),
  );
}

// ── model validation (against the managed catalog) ──────────────────────────

/** One selectable model in the prompt editor. Exported (rather than re-typed in
 *  the client component) so the two halves of this dropdown can't drift —
 *  fragility rule 11; `import type` is erased, so the client stays clean. */
export interface ModelChoice {
  id: string;
  name: string;
  /** A thinker: correct, and SLOW. The editor warns before an interactive task
   *  is pinned to one, because that pairing is invisible until it times out in
   *  production. */
  reasoning: boolean;
}

/** Enabled managed-catalog model ids, for dropdowns and save-time validation. */
export async function catalogModelChoices(): Promise<ModelChoice[]> {
  const cfg = await loadCharConfig();
  if (!cfg) return [];
  return cfg.catalog
    .filter((m) => m.enabled)
    .map((m) => ({ id: m.id, name: m.name, reasoning: m.reasoning === true }));
}

async function assertModelsValid(model: string, fallbacks: string[]): Promise<void> {
  const known = new Set((await catalogModelChoices()).map((m) => m.id));
  if (!known.has(model)) throw new Error(`Model "${model}" is not an enabled catalog model.`);
  if (fallbacks.length > MAX_FALLBACK_CHAIN)
    throw new Error(`At most ${MAX_FALLBACK_CHAIN} fallback models are allowed.`);
  for (const f of fallbacks) {
    if (!known.has(f)) throw new Error(`Fallback model "${f}" is not an enabled catalog model.`);
    if (f === model) throw new Error(`Fallback model "${f}" is the same as the primary model.`);
  }
  if (new Set(fallbacks).size !== fallbacks.length)
    throw new Error("Fallback models must be distinct.");
}

// ── read views ──────────────────────────────────────────────────────────────

export interface PromptListRow {
  task: LlmTask;
  description: string;
  /** The active version number, or null if (impossibly) none is active. */
  activeVersion: number | null;
  activeModel: string | null;
  versionCount: number;
  /** MAX(created_at) across this task's versions (ISO), or null with no versions. */
  lastEditedAt: string | null;
  /** Acceptance rate of the ACTIVE version's runs (accepted / outcomes-known), or
   *  null when it has no scored runs yet. */
  acceptanceRate: number | null;
  /** invalid_output share of the ACTIVE version's runs (audit §5 layer 4 — a
   *  jump means the prompt/pin regressed in prod), or null with no runs. */
  invalidOutputRate: number | null;
}

/** Per-prompt-version run aggregates, keyed by prompt_id. */
async function runStatsByPrompt(
  task: LlmTask,
): Promise<
  Map<
    string,
    { runCount: number; meanCostMicro: number | null; acceptanceRate: number | null; invalidOutputRate: number | null }
  >
> {
  const rows = await db
    .select({
      promptId: llmTaskRun.promptId,
      runCount: sql<number>`count(*)::int`,
      meanCost: sql<number | null>`avg(cost_micro)::float8`,
      accepted: sql<number>`(count(*) filter (where outcome = 'accepted'))::int`,
      known: sql<number>`(count(*) filter (where outcome is not null))::int`,
      invalid: sql<number>`(count(*) filter (where failure_code = 'invalid_output'))::int`,
    })
    .from(llmTaskRun)
    .where(eq(llmTaskRun.task, task))
    .groupBy(llmTaskRun.promptId);
  const map = new Map<
    string,
    { runCount: number; meanCostMicro: number | null; acceptanceRate: number | null; invalidOutputRate: number | null }
  >();
  for (const r of rows) {
    map.set(r.promptId, {
      runCount: r.runCount,
      meanCostMicro: r.meanCost,
      acceptanceRate: r.known > 0 ? r.accepted / r.known : null,
      invalidOutputRate: r.runCount > 0 ? r.invalid / r.runCount : null,
    });
  }
  return map;
}

export async function getPromptsListView(): Promise<PromptListRow[]> {
  const out: PromptListRow[] = [];
  // LLM_TASKS is a fixed handful, so a per-task pass is simpler and clear.
  // ponytail: per-task queries over the closed LLM_TASKS set — no set-based join.
  for (const task of Object.keys(TASK_DEFS) as LlmTask[]) {
    const versions = await db
      .select({
        id: llmPrompt.id,
        version: llmPrompt.version,
        model: llmPrompt.model,
        description: llmPrompt.description,
        active: llmPrompt.active,
        createdAt: llmPrompt.createdAt,
      })
      .from(llmPrompt)
      .where(and(eq(llmPrompt.task, task), eq(llmPrompt.variant, DEFAULT_VARIANT)))
      .orderBy(desc(llmPrompt.version));
    const active = versions.find((v) => v.active);
    const stats = active ? (await runStatsByPrompt(task)).get(active.id) : undefined;
    out.push({
      task,
      description: active?.description ?? TASK_DEFS[task].description,
      activeVersion: active?.version ?? null,
      activeModel: active?.model ?? null,
      versionCount: versions.length,
      lastEditedAt: versions[0]?.createdAt ?? null,
      acceptanceRate: stats?.acceptanceRate ?? null,
      invalidOutputRate: stats?.invalidOutputRate ?? null,
    });
  }
  return out;
}

export interface PromptVersion {
  id: string;
  version: number;
  template: string;
  model: string;
  fallbackModels: string[];
  notes: string | null;
  active: boolean;
  createdAt: string;
  createdBy: string | null;
  runCount: number;
  meanCostMicro: number | null;
  acceptanceRate: number | null;
}

export interface AuditEntry {
  // Derived from the one closed set (fragility rule 5) — never a parallel literal.
  action: PromptAuditAction;
  actorUserId: string;
  createdAt: string;
  version: number | null;
  runCount: number | null;
}

export interface PromptDetailView {
  task: LlmTask;
  description: string;
  variables: { key: string; optional: boolean }[];
  versions: PromptVersion[];
  audit: AuditEntry[];
}

export async function getPromptDetailView(task: LlmTask): Promise<PromptDetailView> {
  const rows = await db
    .select()
    .from(llmPrompt)
    .where(and(eq(llmPrompt.task, task), eq(llmPrompt.variant, DEFAULT_VARIANT)))
    .orderBy(desc(llmPrompt.version));
  const stats = await runStatsByPrompt(task);
  const versions: PromptVersion[] = rows.map((r) => {
    const s = stats.get(r.id);
    return {
      id: r.id,
      version: r.version,
      template: r.template,
      model: r.model,
      // DB-readback boundary (fragility rule 4).
      fallbackModels: fallbackModelsSchema.parse(r.fallbackModels),
      notes: r.notes,
      active: r.active,
      createdAt: r.createdAt,
      createdBy: r.createdBy,
      runCount: s?.runCount ?? 0,
      meanCostMicro: s?.meanCostMicro ?? null,
      acceptanceRate: s?.acceptanceRate ?? null,
    };
  });

  const auditRows = await db
    .select()
    .from(llmPromptAudit)
    .where(eq(llmPromptAudit.task, task))
    .orderBy(desc(llmPromptAudit.createdAt))
    .limit(30);
  const audit: AuditEntry[] = auditRows.map((a) => {
    const detail = a.detail ?? {};
    const version = typeof detail.version === "number" ? detail.version : null;
    const runCount = typeof detail.runCount === "number" ? detail.runCount : null;
    return { action: a.action, actorUserId: a.actorUserId, createdAt: a.createdAt, version, runCount };
  });

  return {
    task,
    description: TASK_DEFS[task].description,
    variables: declaredVariables(task),
    versions,
    audit,
  };
}

export interface PromptRun {
  id: string;
  userId: string;
  groupId: string;
  attempt: number;
  version: number | null;
  model: string;
  input: string;
  /** The validated render variables (playground replay); NULL on rows predating
   *  the column. Raw user content — same R15 reveal gate as input/output. */
  variables: Record<string, unknown> | null;
  output: string | null;
  outcome: TaskOutcome | null;
  finalText: string | null;
  costMicro: number | null;
  durationMs: number | null;
  /** Why it produced nothing (NULL when it produced output) — the difference
   *  between "the user walked away" and "this model never answers". */
  failureCode: TaskFailureCode | null;
  failureDetail: string | null;
  createdAt: string;
}

/**
 * The last N runs for a task — the DEEPEST, most privacy-sensitive view (raw
 * user-authored input/output, R15). Loaded only on an explicit admin reveal, and
 * that reveal is logged via `recordRunsAccess` at the route. Joined to the version
 * number so the UI shows which prompt version produced each run.
 */
export async function getPromptRuns(task: LlmTask, limit = 25): Promise<PromptRun[]> {
  const rows = await db
    .select({
      id: llmTaskRun.id,
      userId: llmTaskRun.userId,
      groupId: llmTaskRun.groupId,
      attempt: llmTaskRun.attempt,
      version: llmPrompt.version,
      model: llmTaskRun.model,
      input: llmTaskRun.input,
      variables: llmTaskRun.variables,
      output: llmTaskRun.output,
      outcome: llmTaskRun.outcome,
      finalText: llmTaskRun.finalText,
      costMicro: llmTaskRun.costMicro,
      durationMs: llmTaskRun.durationMs,
      failureCode: llmTaskRun.failureCode,
      failureDetail: llmTaskRun.failureDetail,
      createdAt: llmTaskRun.createdAt,
    })
    .from(llmTaskRun)
    .innerJoin(llmPrompt, eq(llmTaskRun.promptId, llmPrompt.id))
    .where(eq(llmTaskRun.task, task))
    .orderBy(desc(llmTaskRun.createdAt))
    .limit(Math.min(Math.max(1, limit), 100));
  // `outcome` is a Drizzle `enum` column (DB CHECK-backed), so it already narrows to
  // the TaskOutcome union — no cast/re-validation needed at this boundary.
  return rows;
}

// ── mutations ────────────────────────────────────────────────────────────────

// Serialize concurrent writes on one task (cross-process, releases at COMMIT) —
// the SAME advisory-lock key the boot seed takes (prompt-store.ts), so a first-ever
// seed and a concurrent draft-save serialize instead of racing on version numbers.
function lockTask(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], task: string): Promise<unknown> {
  return tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`llm_prompt:${task}`}, 0))`);
}

/**
 * Append a new DRAFT version (D9b: saved un-activated). Append-only — a brand new
 * `llm_prompt` row at `version = MAX(version)+1`, `active = false`; NEVER an UPDATE
 * of a prior version. Validates the template against the task's declared variables
 * (R17) and the model + fallback chain against the managed catalog before writing.
 */
export async function saveDraftVersion(args: {
  task: LlmTask;
  template: string;
  model: string;
  fallbackModels: string[];
  notes: string;
  actorUserId: string;
}): Promise<PromptDetailView> {
  const template = args.template.trim();
  if (!template) throw new Error("Template cannot be empty.");
  const unknown = incompatiblePlaceholders(args.task, template);
  if (unknown.length)
    throw new Error(
      `Template uses undeclared variable(s): ${unknown.map((u) => `{{${u}}}`).join(", ")}. ` +
        `Declared: ${declaredVariables(args.task).map((v) => v.key).join(", ") || "(none)"}.`,
    );
  await assertModelsValid(args.model, args.fallbackModels);

  await db.transaction(async (tx) => {
    await lockTask(tx, args.task);
    const [maxRow] = await tx
      .select({ max: sql<number | null>`max(version)` })
      .from(llmPrompt)
      .where(eq(llmPrompt.task, args.task));
    const nextVersion = (maxRow?.max ?? 0) + 1;
    await tx.insert(llmPrompt).values({
      task: args.task,
      variant: DEFAULT_VARIANT,
      version: nextVersion,
      template,
      model: args.model,
      fallbackModels: args.fallbackModels,
      notes: args.notes.trim() || null,
      active: false,
      createdBy: args.actorUserId,
    });
  });

  return getPromptDetailView(args.task);
}

/**
 * Activate a version (also the rollback path — rollback IS activating an older
 * version). One advisory-locked transaction: deactivate the current active row,
 * activate the target, and write the R16 audit row (who + when). Deactivate-then-
 * activate ordering keeps the partial unique index satisfied at every statement.
 * Records `rollback` when the target predates the current active version, else
 * `activate`. Re-validates R17 compatibility so an incompatible draft can't go live.
 */
export async function activateVersion(args: {
  task: LlmTask;
  promptId: string;
  actorUserId: string;
}): Promise<PromptDetailView> {
  await db.transaction(async (tx) => {
    await lockTask(tx, args.task);

    const [target] = await tx
      .select()
      .from(llmPrompt)
      .where(and(eq(llmPrompt.id, args.promptId), eq(llmPrompt.task, args.task)))
      .limit(1);
    if (!target) throw new Error("Version not found for this task.");

    const [current] = await tx
      .select({ id: llmPrompt.id, version: llmPrompt.version })
      .from(llmPrompt)
      .where(
        and(
          eq(llmPrompt.task, args.task),
          eq(llmPrompt.variant, DEFAULT_VARIANT),
          eq(llmPrompt.active, true),
        ),
      )
      .limit(1);

    // Already the active version → nothing to change, nothing to audit.
    if (current && current.id === target.id) return;

    const unknown = incompatiblePlaceholders(args.task, target.template);
    if (unknown.length)
      throw new Error(
        `Cannot activate: template uses undeclared variable(s) ${unknown
          .map((u) => `{{${u}}}`)
          .join(", ")} (the task's variables schema changed).`,
      );

    // Playground gate: a NEVER-live admin-authored version needs one PASSED test
    // of this exact template+model before it can go live. Two exemptions, both
    // deliberate: a version with a prior activate/rollback audit entry was live
    // before (an incident rollback must never be blocked), and the code-shipped
    // seed (createdBy NULL) is vetted in the repo and is also the row that
    // predates the playground.
    const wasLive = await db
      .select({ id: llmPromptAudit.id })
      .from(llmPromptAudit)
      .where(eq(llmPromptAudit.promptId, target.id))
      .limit(1);
    if (target.createdBy !== null && wasLive.length === 0) {
      const tested = await hasPassingTestRun(args.task, target.template, target.model);
      if (!tested)
        throw new Error(
          "Cannot activate an untested version: run this template and model in the playground until the output passes validation, then activate.",
        );
    }

    const kind = current && target.version < current.version ? "rollback" : "activate";

    // Deactivate current FIRST so the partial unique index is never momentarily
    // violated, then activate the target (scoped by task, defence in depth).
    await tx
      .update(llmPrompt)
      .set({ active: false })
      .where(and(eq(llmPrompt.task, args.task), eq(llmPrompt.variant, DEFAULT_VARIANT), eq(llmPrompt.active, true)));
    await tx.update(llmPrompt).set({ active: true }).where(eq(llmPrompt.id, target.id));

    await tx.insert(llmPromptAudit).values({
      actorUserId: args.actorUserId,
      action: kind,
      task: args.task,
      promptId: target.id,
      detail: { version: target.version, previousVersion: current?.version ?? null },
    });
  });

  // An admin edit is live on every replica within the resolver TTL; drop the local
  // cache immediately so this replica serves the new active version at once.
  reloadPrompts();
  return getPromptDetailView(args.task);
}

/**
 * R15 access log: record that an admin revealed the raw run input/output for a
 * task. Called by the runs route BEFORE the raw content leaves the server, so the
 * access is auditable even if the response never reaches the client.
 */
export async function recordRunsAccess(args: {
  task: LlmTask;
  actorUserId: string;
  runCount: number;
}): Promise<void> {
  await db.insert(llmPromptAudit).values({
    actorUserId: args.actorUserId,
    action: "view_runs",
    task: args.task,
    promptId: null,
    detail: { runCount: args.runCount },
  });
}
