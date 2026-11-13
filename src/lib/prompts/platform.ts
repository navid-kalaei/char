// The PromptPlatform adapter — the ONE seam through which the app reads active
// prompts and writes run traces to an external prompt-management/observability
// platform (D1). The v1 interface is deliberately just `getActive` + `writeTrace`;
// search/eval/assign methods arrive only when their expansions unlock.
//
// THIS is the single module a real platform SDK is imported into (golden rule):
// iteration 6 adds a real implementation beside FakePlatform and points the
// selector at it — a swap that touches only this file. Until then FakePlatform is
// the only implementation.
//
// FakePlatform mirrors the CHAR_FAKE_INFERENCE seam: it fakes ONLY the external
// platform boundary and stays deterministic with ZERO spend — `writeTrace` records
// in-process (no network), and `getActive` reads the REAL authoritative Postgres
// `llm_prompt` row (Postgres is the system of record regardless of platform). So
// the whole spine runs against real data with no external dependency.

import { randomUUID } from "crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/index";
import { llmPrompt } from "@/db/schema";
import {
  assertLlmTask,
  fallbackModelsSchema,
  type LlmTask,
} from "@/lib/prompts/tasks";
import { assertNever } from "@/lib/utils";
import { numEnv } from "@/lib/env-flags";
import { reportError } from "@/lib/report-error";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { PRIVATE_REDACTED } from "@/lib/chat/private-chat";

/** The active prompt for a task, as the app consumes it. */
export interface ActivePrompt {
  id: string;
  task: LlmTask;
  variant: string;
  version: number;
  template: string;
  model: string;
  fallbackModels: string[];
}

/** One execution trace mirrored to the platform. For `runTask` executions,
 *  Postgres `llm_task_run` is the authoritative copy (written by the executor,
 *  iteration 2) and this is the derived, rebuildable view. Non-task generations
 *  (chat replies, screens, image renders, …) reuse the same shape via
 *  `traceGeneration` with a synthesized id — `task` is any trace name, not only
 *  an `LlmTask`. `userId` stays REQUIRED: per-user erasure (R15b) enumerates the
 *  platform by trace-body userId, so an untagged trace would be unerasable. */
export interface TaskRunTrace {
  id: string;
  userId: string;
  task: string;
  promptId: string | null;
  model: string;
  groupId: string | null;
  attempt: number;
  input: string;
  output: string | null;
  costMicro: number | null;
  durationMs: number | null;
  outcome: "accepted" | "regenerated" | "edited" | "rejected" | null;
  finalText: string | null;
  createdAt: string;
  /** Flow grouping (Langfuse session): `chat:<id>` | `studio:<id>` | `build:<memberId>` | `deal:<id>`. */
  sessionId?: string;
  /** The active prompt's version/variant, when one drove this generation. */
  promptVersion?: number;
  variant?: string;
  /** Failed generations mirror with level ERROR + the classified failure. */
  level?: "ERROR";
  statusMessage?: string;
  /** Per-path context (chatId, messageId, servedModel, image hash, …). */
  metadata?: Record<string, unknown>;
  /**
   * Multi-stage flow nesting. When set, this generation is emitted as a CHILD
   * OBSERVATION under the trace whose id is `flowId` (created/upserted with
   * `flowName` + this run's userId/sessionId), instead of a standalone trace —
   * that is what renders a build/turn as ONE tree in the Langfuse UI. All
   * stages of one flow pass the SAME flowId (the owning entity's id: build
   * memberId, studio turnId, a minted per-chat-turn uuid, …). The flow trace
   * carries the userId, so per-user erasure (R15b) still reaches every stage.
   */
  flowId?: string;
  /** Trace name for the flow (e.g. "creator_build") — used on trace upsert. */
  flowName?: string;
}

/** One categorical score attached to an existing trace (e.g. the wand outcome). */
export interface TraceScore {
  traceId: string;
  name: string;
  /** A string is a CATEGORICAL label (the wand outcomes); a number is a NUMERIC
   *  score (the eval harness's 0–1 metrics). */
  value: string | number;
}

/** One eval-harness dataset run item link — see `PromptPlatform.linkDatasetRunItem`. */
export interface DatasetRunItem {
  dataset: string;
  runName: string;
  runMetadata?: Record<string, unknown>;
  itemId: string;
  traceId: string;
}

/**
 * Outcome of ONE per-user erasure pass. Deletion on a real platform is queued and
 * asynchronous (Langfuse takes ~40s+ to actually drop a trace), so a 2xx on the
 * DELETE proves nothing. The only sound proof of erasure is ENUMERATION:
 *
 *   verified  ⇔  complete && found === 0
 *
 * i.e. a pass that ran to completion (not cut short by the wall-clock budget, the
 * page cap, a malformed page, or a throw) and listed zero matching traces. Anything
 * else means "try again later" — which is what `pending_trace_erasure` + the daily
 * retention drain exist to do (sweep #11).
 */
export interface TraceDeleteResult {
  /** false when the pass stopped short — the derived copy may still hold traces. */
  complete: boolean;
  /** Matching traces this pass enumerated. 0 = nothing left to erase. */
  found: number;
}

export interface PromptPlatform {
  /** The active prompt for (task, variant), or null when none is active. The
   *  resolver (`getActivePrompt`) is fail-loud on null; this method itself does not
   *  decide policy. */
  getActive(task: LlmTask, variant?: string): Promise<ActivePrompt | null>;
  /** Mirror an authoritative run trace to the platform. Best-effort by contract —
   *  Postgres is the system of record, so a platform write failure must never fail
   *  the task. */
  writeTrace(run: TaskRunTrace): Promise<void>;
  /** Attach a categorical score to an already-mirrored trace (e.g. the wand's
   *  Accept/Regenerate/Edit outcome). Best-effort like `writeTrace` — Postgres
   *  (`llm_task_run.outcome`) stays authoritative; a platform failure must never
   *  fail the outcome write. */
  writeScore(score: TraceScore): Promise<void>;
  /** Eval harness (§5 layer 2): make sure a named dataset exists. OPTIONAL so
   *  ad-hoc test fakes stay valid; both shipped platforms implement it, and the
   *  eval runner fails loud when its platform lacks the trio. Unlike the trace
   *  writes these THROW on failure — an eval run whose scores silently vanish
   *  is worse than one that stops. */
  ensureDataset?(name: string): Promise<void>;
  /** Upsert one fixture case into a dataset (item id = the case id, so re-runs
   *  update in place instead of duplicating). */
  upsertDatasetItem?(args: {
    dataset: string;
    id: string;
    input: unknown;
    expectedOutput?: unknown;
  }): Promise<void>;
  /** Link one executed case's trace into a named dataset run (the per-prompt-
   *  version scoreboard grouping in the Langfuse UI). */
  linkDatasetRunItem?(item: DatasetRunItem): Promise<void>;
  /** Best-effort per-user trace cascade-delete (R15b) — called when a user account
   *  is deleted. Postgres `llm_task_run` is the AUTHORITATIVE delete (that is what
   *  counts); this clears the derived platform copy. A failure here must never fail
   *  the account deletion. Self-hostable + per-user cascade-delete is a HARD D1
   *  platform-selection disqualifier, so every adapter must implement it.
   *
   *  Returns whether the pass ERASED EVERYTHING (see `TraceDeleteResult`) so the
   *  caller can keep re-driving until it did; never throws. */
  deleteTraces(userId: string): Promise<TraceDeleteResult>;
  /** Best-effort erase of ONE flow's derived traces (a hard-deleted chat's
   *  `chat:<id>` session), scoped to its user too. Never throws. Optional so
   *  ad-hoc test fakes stay valid. What it misses ages out with the retention
   *  prune (RAW_BODY_RETENTION_DAYS). */
  deleteSessionTraces?(userId: string, sessionId: string): Promise<TraceDeleteResult>;
  /** Best-effort retention prune (R15c) — erase derived traces OLDER than `cutoffIso`.
   *  Same window as the Postgres raw-body scrub (RAW_BODY_RETENTION_DAYS), driven from
   *  our loop because Langfuse OSS TTL is Enterprise-gated. Best-effort like
   *  `deleteTraces`: Postgres already scrubbed the authoritative copy, so a failure here
   *  is reported, never thrown into the retention sweep. */
  pruneTracesOlderThan(cutoffIso: string): Promise<void>;
}

/**
 * The one authoritative active-prompt read, shared by EVERY platform. Postgres is
 * the system of record regardless of platform (§0), so `getActive` never forks:
 * Fake and Langfuse both call this. Validates the closed-set `task` and the
 * `fallback_models` jsonb at the DB-readback boundary (fragility rule 4).
 */
async function readActivePrompt(
  task: LlmTask,
  variant = "default",
): Promise<ActivePrompt | null> {
  const rows = await db
    .select()
    .from(llmPrompt)
    .where(
      and(
        eq(llmPrompt.task, task),
        eq(llmPrompt.variant, variant),
        eq(llmPrompt.active, true),
      ),
    )
    // The partial unique index guarantees ≤1 active row; desc(version) is belt +
    // suspenders so a (constraint-impossible) tie still resolves deterministically.
    .orderBy(desc(llmPrompt.version))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    // DB-readback boundary: re-validate the closed set — a stale row for a
    // since-removed task fails loud instead of leaking through.
    task: assertLlmTask(row.task, `llm_prompt.id=${row.id}`),
    variant: row.variant,
    version: row.version,
    template: row.template,
    model: row.model,
    fallbackModels: fallbackModelsSchema.parse(row.fallbackModels),
  };
}

/**
 * Deterministic, zero-spend test double for the external platform. `getActive`
 * reads the authoritative Postgres active row (shared `readActivePrompt`);
 * `writeTrace` appends to a bounded in-process ring so tests can assert on the
 * derived view without any network I/O.
 */
export class FakePlatform implements PromptPlatform {
  private traces: TaskRunTrace[] = [];
  private scores: TraceScore[] = [];
  private datasets = new Map<string, Map<string, unknown>>();
  private datasetRunItems: DatasetRunItem[] = [];
  private static readonly MAX_TRACES = 1000;

  async getActive(task: LlmTask, variant = "default"): Promise<ActivePrompt | null> {
    return readActivePrompt(task, variant);
  }

  async writeTrace(run: TaskRunTrace): Promise<void> {
    this.traces.push(run);
    if (this.traces.length > FakePlatform.MAX_TRACES) {
      this.traces.splice(0, this.traces.length - FakePlatform.MAX_TRACES);
    }
  }

  async writeScore(score: TraceScore): Promise<void> {
    // Same-name score on the same trace upserts (mirrors the Langfuse stable
    // event id), so a changed outcome replaces rather than duplicates.
    this.scores = this.scores.filter(
      (s) => !(s.traceId === score.traceId && s.name === score.name),
    );
    this.scores.push(score);
    if (this.scores.length > FakePlatform.MAX_TRACES) {
      this.scores.splice(0, this.scores.length - FakePlatform.MAX_TRACES);
    }
  }

  async ensureDataset(name: string): Promise<void> {
    if (!this.datasets.has(name)) this.datasets.set(name, new Map());
  }

  async upsertDatasetItem(args: {
    dataset: string;
    id: string;
    input: unknown;
    expectedOutput?: unknown;
  }): Promise<void> {
    await this.ensureDataset(args.dataset);
    this.datasets.get(args.dataset)?.set(args.id, args);
  }

  async linkDatasetRunItem(item: DatasetRunItem): Promise<void> {
    this.datasetRunItems.push(item);
  }

  async deleteTraces(userId: string): Promise<TraceDeleteResult> {
    // In-process and synchronous, so the pass is always complete; `found` counts what
    // this pass had to remove (0 on an already-clean user → verified erasure).
    const found = this.traces.filter((t) => t.userId === userId).length;
    this.traces = this.traces.filter((t) => t.userId !== userId);
    return { complete: true, found };
  }

  async deleteSessionTraces(userId: string, sessionId: string): Promise<TraceDeleteResult> {
    const hit = (t: TaskRunTrace) => t.userId === userId && t.sessionId === sessionId;
    const found = this.traces.filter(hit).length;
    this.traces = this.traces.filter((t) => !hit(t));
    return { complete: true, found };
  }

  async pruneTracesOlderThan(cutoffIso: string): Promise<void> {
    // createdAt is an ISO-8601 string; lexical compare == chronological for that format.
    this.traces = this.traces.filter((t) => t.createdAt >= cutoffIso);
  }

  // --- test helpers (no production caller) ---
  /** Traces recorded since the last reset — for test assertions on the mirror. */
  recordedTraces(): readonly TaskRunTrace[] {
    return this.traces;
  }
  /** Scores recorded since the last reset — for test assertions on outcomes. */
  recordedScores(): readonly TraceScore[] {
    return this.scores;
  }
  /** Dataset run items recorded since the last reset — for eval-runner tests. */
  recordedDatasetRunItems(): readonly DatasetRunItem[] {
    return this.datasetRunItems;
  }
  reset(): void {
    this.traces = [];
    this.scores = [];
    this.datasets = new Map();
    this.datasetRunItems = [];
  }
}

// ── Langfuse REST client (the ONE place a Langfuse client may live, golden rule) ──
// We talk to Langfuse's public HTTP API directly with `fetch` rather than pulling
// in the SDK: no new dependency, full control over the bounded timeout, and the
// grep-guard test (scripts/langfuse-tests.ts) still enforces the isolation for the
// day an SDK is added. Every call is best-effort — Postgres is authoritative, so a
// Langfuse outage must never fail a task (writeTrace) or an account deletion
// (deleteTraces). Nothing here throws into the caller.

// Langfuse HTTP response shapes, validated at the boundary (fragility rule 4) —
// never `as T` a body we didn't parse.
const ingestionResponseSchema = z.object({
  successes: z.array(z.object({ id: z.string(), status: z.number() })),
  errors: z.array(z.object({ id: z.string(), status: z.number(), message: z.string().nullish() })),
});
const tracesListResponseSchema = z.object({
  data: z.array(z.object({ id: z.string() })),
  meta: z.object({ totalPages: z.number() }),
});
const deleteResponseSchema = z.object({ message: z.string() });

// Per-field char ceiling for trace input/output sent to Langfuse. Chat prompts can
// approach the model's full context window (hundreds of KB); past the ingestion
// size limit Langfuse drops the whole event, so the clamp keeps the biggest —
// most interesting — traces visible at the cost of a truncated tail.
const DEFAULT_IO_CLAMP_CHARS = 200_000;
function clampIo(text: string): string {
  const cap = numEnv(process.env.CHAR_LANGFUSE_IO_CLAMP, DEFAULT_IO_CLAMP_CHARS);
  if (cap <= 0 || text.length <= cap) return text;
  return `${text.slice(0, cap)}\n…[clamped ${text.length - cap} chars]`;
}

const DELETE_PAGE_SIZE = 100;
// Paranoia backstop against a bogus `totalPages` from Langfuse — the real bound on
// how long account deletion may block is the wall-clock budget below, not this. If
// we ever hit it we do NOT silently stop (that would leave intimate content in the
// derived copy, an R15b breach); we reportError so the incompleteness is tracked.
const MAX_DELETE_PAGES = 1000;

/**
 * Real derived-trace sink backed by a self-hosted Langfuse instance. `getActive`
 * still reads Postgres (prompts are NOT in Langfuse, §0); only `writeTrace` and
 * `deleteTraces` cross the network, both best-effort and timeout-bounded.
 */
export class LangfusePlatform implements PromptPlatform {
  private readonly host: string;
  private readonly authHeader: string;
  private readonly configured: boolean;
  private readonly timeoutMs: number;
  private readonly deleteBudgetMs: number;

  constructor() {
    this.host = (process.env.LANGFUSE_HOST ?? "").trim().replace(/\/+$/, "");
    const pk = (process.env.LANGFUSE_PUBLIC_KEY ?? "").trim();
    const sk = (process.env.LANGFUSE_SECRET_KEY ?? "").trim();
    this.configured = this.host !== "" && pk !== "" && sk !== "";
    this.authHeader = `Basic ${Buffer.from(`${pk}:${sk}`).toString("base64")}`;
    this.timeoutMs = numEnv(process.env.CHAR_LANGFUSE_TIMEOUT_MS, 5000);
    // Overall wall-clock ceiling for a per-user delete sweep, so a slow-but-up
    // Langfuse can't block an account deletion for minutes (per-call timeout only
    // bounds one request). check:env (phase 2) enforces config in prod.
    this.deleteBudgetMs = numEnv(process.env.CHAR_LANGFUSE_DELETE_BUDGET_MS, 30_000);
    // We are only ever constructed when CHAR_PROMPT_PLATFORM=langfuse selected us
    // (makePlatform), so a missing host/key here is a real misconfig — surface it
    // once instead of silently no-op'ing every trace write and delete.
    if (!this.configured) {
      reportError(
        "prompt.langfuse.unconfigured",
        new Error("CHAR_PROMPT_PLATFORM=langfuse but LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY is missing — traces will not be written or deleted"),
      );
    }
  }

  async getActive(task: LlmTask, variant = "default"): Promise<ActivePrompt | null> {
    return readActivePrompt(task, variant);
  }

  /** One bounded, aborted-on-timeout HTTP call. Throws on network/timeout/HTTP
   *  error — every caller wraps it so nothing escapes into the task path. */
  private async call(path: string, init: RequestInit): Promise<unknown> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.host}${path}`, {
        ...init,
        signal: ctrl.signal,
        headers: { Authorization: this.authHeader, "Content-Type": "application/json" },
      });
      if (!res.ok) throw new Error(`langfuse ${init.method ?? "GET"} ${path} → ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async writeTrace(run: TaskRunTrace): Promise<void> {
    if (!this.configured) return; // check:env (phase 2) enforces config in prod.
    try {
      const metadata = {
        promptId: run.promptId,
        attempt: run.attempt,
        groupId: run.groupId,
        model: run.model,
        ...(run.promptVersion != null ? { promptVersion: run.promptVersion } : {}),
        ...(run.variant != null ? { variant: run.variant } : {}),
        ...(run.statusMessage != null ? { statusMessage: run.statusMessage } : {}),
        ...run.metadata,
      };
      // Chat prompts can approach the model's context window; unclamped they blow
      // Langfuse's ingestion size limits and the biggest (most interesting) traces
      // silently drop. One clamp here covers every path.
      const input = clampIo(run.input);
      const output = run.output == null ? null : clampIo(run.output);
      // trace.id = run.id makes the mirror idempotent (Langfuse upserts by id) and
      // gives deleteTraces a stable handle. Cost + duration ride a nested generation
      // observation — the only place Langfuse's cost/latency dashboards read them.
      const startMs = Date.parse(run.createdAt);
      const endTime = Number.isFinite(startMs)
        ? new Date(startMs + (run.durationMs ?? 0)).toISOString()
        : run.createdAt;
      // Flow mode (`flowId` set): the generation nests as a CHILD OBSERVATION
      // under one shared flow trace, so a multi-stage flow (build, turn, …)
      // renders as ONE tree in the UI. The flow trace-create is a minimal
      // UPSERT — id/name/userId/sessionId/timestamp only, NO input/output/
      // metadata, because every stage re-emits it and a full body would let
      // the last stage clobber its siblings. Flat mode (no flowId) keeps the
      // original one-trace-per-generation shape.
      const traceId = run.flowId ?? run.id;
      const batch: unknown[] = [
        {
          id: `${run.id}-trace`,
          type: "trace-create",
          timestamp: run.createdAt,
          body: {
            id: traceId,
            name: run.flowId != null ? run.flowName ?? run.task : run.task,
            userId: run.userId,
            ...(run.sessionId != null ? { sessionId: run.sessionId } : {}),
            // The trace carries the AUTHORITATIVE run time, not ingestion time — so
            // Langfuse dashboards show when the task actually ran, and retention-by-age
            // (`pruneTracesOlderThan` → `toTimestamp`) prunes on real run age. Without
            // this, Langfuse stamps every trace at ingestion, and the age window can't
            // see a run's true timestamp.
            timestamp: run.createdAt,
            ...(run.flowId == null ? { input, output, metadata } : {}),
          },
        },
        {
          id: `${run.id}-gen`,
          type: "generation-create",
          timestamp: run.createdAt,
          body: {
            id: `${run.id}-gen`,
            traceId,
            name: run.task,
            model: run.model,
            input,
            output,
            startTime: run.createdAt,
            endTime,
            // level/statusMessage ride the observation — that's what Langfuse's
            // error filters and the red trace badge read.
            ...(run.level != null ? { level: run.level } : {}),
            ...(run.statusMessage != null ? { statusMessage: run.statusMessage } : {}),
            ...(run.costMicro != null ? { costDetails: { total: run.costMicro / MICRO_PER_USD } } : {}),
            metadata,
          },
        },
      ];
      // Ingestion returns 207 with a per-item errors[] that `call()` treats as ok
      // (2xx), so a shape drift here is our only signal that partial failures went
      // unread — surface both the reported errors and an unparseable 2xx body.
      const parsed = ingestionResponseSchema.safeParse(
        await this.call("/api/public/ingestion", { method: "POST", body: JSON.stringify({ batch }) }),
      );
      if (!parsed.success) {
        reportError("prompt.langfuse.writeTrace", new Error("langfuse ingestion response shape drifted"), {
          runId: run.id,
        });
      } else if (parsed.data.errors.length > 0) {
        reportError("prompt.langfuse.writeTrace", new Error("langfuse ingestion reported errors"), {
          runId: run.id,
          errors: parsed.data.errors.length,
        });
      }
    } catch (err) {
      reportError("prompt.langfuse.writeTrace", err, { runId: run.id, task: run.task });
    }
  }

  async writeScore(score: TraceScore): Promise<void> {
    if (!this.configured) return;
    try {
      // Stable event id ⇒ a re-recorded outcome upserts the same score instead of
      // duplicating. Categorical: outcome values are labels, not a made-up ordinal.
      const batch: unknown[] = [
        {
          id: `${score.traceId}-score-${score.name}`,
          type: "score-create",
          timestamp: new Date().toISOString(),
          body: {
            id: `${score.traceId}-score-${score.name}`,
            traceId: score.traceId,
            name: score.name,
            value: score.value,
            // String = label (wand outcomes); number = the eval harness's metrics.
            dataType: typeof score.value === "number" ? "NUMERIC" : "CATEGORICAL",
          },
        },
      ];
      const parsed = ingestionResponseSchema.safeParse(
        await this.call("/api/public/ingestion", { method: "POST", body: JSON.stringify({ batch }) }),
      );
      if (!parsed.success || parsed.data.errors.length > 0) {
        reportError("prompt.langfuse.writeScore", new Error("langfuse score ingestion failed"), {
          traceId: score.traceId,
          name: score.name,
        });
      }
    } catch (err) {
      reportError("prompt.langfuse.writeScore", err, { traceId: score.traceId, name: score.name });
    }
  }

  // ── Eval-harness dataset trio (scripts/evals). THROW on failure, unlike the
  // trace writes: these run only inside a deliberate paid eval run, where a
  // silently unrecorded score is worse than a stopped run. ──────────────────
  async ensureDataset(name: string): Promise<void> {
    if (!this.configured) throw new Error("Langfuse platform is not configured");
    await this.call("/api/public/v2/datasets", { method: "POST", body: JSON.stringify({ name }) });
  }

  async upsertDatasetItem(args: {
    dataset: string;
    id: string;
    input: unknown;
    expectedOutput?: unknown;
  }): Promise<void> {
    if (!this.configured) throw new Error("Langfuse platform is not configured");
    await this.call("/api/public/dataset-items", {
      method: "POST",
      body: JSON.stringify({
        datasetName: args.dataset,
        id: args.id,
        input: args.input,
        ...(args.expectedOutput !== undefined ? { expectedOutput: args.expectedOutput } : {}),
      }),
    });
  }

  async linkDatasetRunItem(item: DatasetRunItem): Promise<void> {
    if (!this.configured) throw new Error("Langfuse platform is not configured");
    await this.call("/api/public/dataset-run-items", {
      method: "POST",
      body: JSON.stringify({
        runName: item.runName,
        datasetItemId: item.itemId,
        traceId: item.traceId,
        ...(item.runMetadata ? { metadata: item.runMetadata } : {}),
      }),
    });
  }

  async deleteTraces(userId: string): Promise<TraceDeleteResult> {
    // Unconfigured = there is no derived copy to erase, so the obligation is met.
    if (!this.configured) return { complete: true, found: 0 };
    // R15b per-user erase: page every trace tagged with this userId, then queue delete.
    return this.deleteByFilter(`userId=${encodeURIComponent(userId)}`, "prompt.langfuse.deleteTraces", {
      userId,
    });
  }

  async deleteSessionTraces(userId: string, sessionId: string): Promise<TraceDeleteResult> {
    if (!this.configured) return { complete: true, found: 0 };
    return this.deleteByFilter(
      `userId=${encodeURIComponent(userId)}&sessionId=${encodeURIComponent(sessionId)}`,
      "prompt.langfuse.deleteSessionTraces",
      { userId, sessionId },
    );
  }

  async pruneTracesOlderThan(cutoffIso: string): Promise<void> {
    if (!this.configured) return;
    // R15c retention: same paging+delete engine, filtered by Langfuse's `toTimestamp`
    // (traces before that instant) instead of userId. Same wall-clock budget — a large
    // backlog that exceeds it is reported and chipped away on the next daily tick.
    await this.deleteByFilter(
      `toTimestamp=${encodeURIComponent(cutoffIso)}`,
      "prompt.langfuse.pruneTraces",
      { cutoff: cutoffIso },
    );
  }

  /**
   * Collect every trace matching `filter` (a ready-to-append query string), then queue
   * their deletion. Langfuse's public delete is by trace-id, so we page the matching
   * ids first and DELETE them in batches. Both erasure paths (per-user R15b, retention
   * R15c) require a COMPLETE erase of this derived copy (it holds intimate content), so
   * we never silently stop short: any incompleteness — the wall-clock budget, a
   * malformed page, or the paranoia page cap — is reported so it becomes a tracked
   * incident, not a silent leak. Bounded by `deleteBudgetMs` so it can't block the
   * caller for long; the authoritative Postgres delete/scrub already happened.
   *
   * Returns the pass outcome (`TraceDeleteResult`). For the per-user path that return
   * value is load-bearing: `pending_trace_erasure` keeps the obligation alive until a
   * pass reports complete-and-empty (sweep #11). The age-based retention path ignores
   * it — it re-runs on its own schedule anyway.
   */
  private async deleteByFilter(
    filter: string,
    errKey: string,
    ctx: Record<string, unknown>,
  ): Promise<TraceDeleteResult> {
    const deadline = Date.now() + this.deleteBudgetMs;
    const ids: string[] = [];
    let incomplete = false;
    try {
      let totalPages = 1;
      for (let page = 1; page <= totalPages; page++) {
        if (Date.now() > deadline) {
          incomplete = true;
          break;
        }
        const parsed = tracesListResponseSchema.safeParse(
          await this.call(`/api/public/traces?${filter}&page=${page}&limit=${DELETE_PAGE_SIZE}`, {
            method: "GET",
          }),
        );
        if (!parsed.success) {
          incomplete = true;
          break;
        }
        for (const t of parsed.data.data) ids.push(t.id);
        totalPages = parsed.data.meta.totalPages;
        if (totalPages > MAX_DELETE_PAGES) {
          totalPages = MAX_DELETE_PAGES;
          incomplete = true;
        }
        if (parsed.data.data.length === 0) break;
      }
      for (let i = 0; i < ids.length; i += DELETE_PAGE_SIZE) {
        if (Date.now() > deadline) {
          incomplete = true;
          break;
        }
        deleteResponseSchema.safeParse(
          await this.call("/api/public/traces", {
            method: "DELETE",
            body: JSON.stringify({ traceIds: ids.slice(i, i + DELETE_PAGE_SIZE) }),
          }),
        );
      }
    } catch (err) {
      reportError(errKey, err, { ...ctx, collected: ids.length });
      return { complete: false, found: ids.length };
    }
    if (incomplete) {
      reportError(
        `${errKey}.incomplete`,
        new Error("Langfuse trace deletion did not fully complete — the derived copy may still hold matching traces (the per-user path is re-driven from pending_trace_erasure on the next retention tick)"),
        { ...ctx, collected: ids.length },
      );
    }
    return { complete: !incomplete, found: ids.length };
  }
}

// ── Selector ──────────────────────────────────────────────────────────────────
// CHAR_PROMPT_PLATFORM is a closed union resolved ONCE. Unset/'fake' → FakePlatform
// (production is unchanged until this is deliberately flipped); 'langfuse' → the
// real sink. Garbage fails loud at first use rather than silently mis-selecting.
export type PlatformKind = "fake" | "langfuse";

function resolvePlatformKind(): PlatformKind {
  const raw = (process.env.CHAR_PROMPT_PLATFORM ?? "").trim().toLowerCase();
  if (raw === "" || raw === "fake") return "fake";
  if (raw === "langfuse") return "langfuse";
  throw new Error(`Invalid CHAR_PROMPT_PLATFORM=${JSON.stringify(raw)} (expected 'fake' | 'langfuse')`);
}

function makePlatform(kind: PlatformKind): PromptPlatform {
  switch (kind) {
    case "fake":
      return new FakePlatform();
    case "langfuse":
      return new LangfusePlatform();
    default:
      return assertNever(kind);
  }
}

// Lazily selected on first use so the env flag is read at runtime (not import time).
let platform: PromptPlatform | null = null;

export function getPromptPlatform(): PromptPlatform {
  if (!platform) platform = makePlatform(resolvePlatformKind());
  return platform;
}

/** Override the platform (tests only — e.g. to assert `writeTrace` wiring). */
export function setPromptPlatform(p: PromptPlatform): void {
  platform = p;
}

/**
 * Which sink the app is currently pointed at.
 *
 * Load-bearing for erasure (R15b): an erasure obligation belongs to the sink that
 * holds the copy, and only that sink can certify it discharged. Without this, a
 * `langfuse → fake` flip would let FakePlatform — which has no durable copy and
 * trivially reports "nothing found" — silently clear obligations against a Langfuse
 * instance that still holds the traces. `pending_trace_erasure.platform` stamps this
 * value at mark time so the drain can only discharge its own rows.
 *
 * Reads the env each call (cheap, and the selector is the single source of truth);
 * `setPromptPlatform` does NOT change it, since a test double stands in for whichever
 * sink the env names.
 */
export function promptPlatformKind(): PlatformKind {
  return resolvePlatformKind();
}

/**
 * Fire-and-forget generation trace for AI paths with no `llm_task_run` row (chat
 * replies, screens, build stages, image renders, …). Synthesizes a trace id and
 * timestamp, then mirrors best-effort — never throws, never blocks the caller.
 * `userId` is REQUIRED so every trace stays erasable (R15b). The trace-coverage
 * guard (scripts/langfuse-tests.ts) enforces that every provider call site goes
 * through `runTask` or this helper.
 */
export function traceGeneration(args: {
  userId: string;
  /** Trace name — an `LlmTask`, or a non-task name (`chat_reply`, `image_render`, …). */
  task: string;
  model: string;
  input: string;
  output: string | null;
  sessionId?: string;
  groupId?: string | null;
  promptId?: string | null;
  promptVersion?: number;
  variant?: string;
  costMicro?: number | null;
  durationMs?: number | null;
  level?: "ERROR";
  statusMessage?: string;
  metadata?: Record<string, unknown>;
  /** Nest this generation under a shared flow trace — see `TaskRunTrace.flowId`. */
  flowId?: string;
  flowName?: string;
  /** A PRIVATE chat's generation (private-chat.ts): `input` and `output` are
   *  replaced by `PRIVATE_REDACTED` HERE, before the trace reaches any platform
   *  (Fake or Langfuse). Cost, duration, model, ids and `metadata` are kept —
   *  margin sweeps and host health read them. Callers must keep text out of
   *  `metadata` / `statusMessage` themselves (ids, codes, numbers only).
   *  REQUIRED, so no call site can default to "not private": a generation
   *  that is not a chat turn passes `false`. */
  private: boolean;
}): void {
  const redact = args.private;
  void getPromptPlatform()
    .writeTrace({
      id: randomUUID(),
      userId: args.userId,
      task: args.task,
      promptId: args.promptId ?? null,
      model: args.model,
      groupId: args.groupId ?? null,
      attempt: 1,
      input: redact ? PRIVATE_REDACTED : args.input,
      output: redact && args.output !== null ? PRIVATE_REDACTED : args.output,
      costMicro: args.costMicro ?? null,
      durationMs: args.durationMs ?? null,
      outcome: null,
      finalText: null,
      createdAt: new Date().toISOString(),
      sessionId: args.sessionId,
      promptVersion: args.promptVersion,
      variant: args.variant,
      level: args.level,
      statusMessage: args.statusMessage,
      metadata: args.metadata,
      flowId: args.flowId,
      flowName: args.flowName,
    })
    .catch(() => {});
}
