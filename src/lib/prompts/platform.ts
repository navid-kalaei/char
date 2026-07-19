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

/** One execution trace mirrored to the platform. Postgres `llm_task_run` is the
 *  authoritative copy (written by the executor, iteration 2); this is the derived,
 *  rebuildable view the platform stores. */
export interface TaskRunTrace {
  id: string;
  userId: string;
  task: LlmTask;
  promptId: string;
  model: string;
  groupId: string;
  attempt: number;
  input: string;
  output: string | null;
  costMicro: number | null;
  durationMs: number | null;
  outcome: "accepted" | "regenerated" | "edited" | "rejected" | null;
  finalText: string | null;
  createdAt: string;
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
  /** Best-effort per-user trace cascade-delete (R15b) — called when a user account
   *  is deleted. Postgres `llm_task_run` is the AUTHORITATIVE delete (that is what
   *  counts); this clears the derived platform copy. A failure here must never fail
   *  the account deletion. Self-hostable + per-user cascade-delete is a HARD D1
   *  platform-selection disqualifier, so every adapter must implement it.
   *
   *  Returns whether the pass ERASED EVERYTHING (see `TraceDeleteResult`) so the
   *  caller can keep re-driving until it did; never throws. */
  deleteTraces(userId: string): Promise<TraceDeleteResult>;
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

  async deleteTraces(userId: string): Promise<TraceDeleteResult> {
    // In-process and synchronous, so the pass is always complete; `found` counts what
    // this pass had to remove (0 on an already-clean user → verified erasure).
    const found = this.traces.filter((t) => t.userId === userId).length;
    this.traces = this.traces.filter((t) => t.userId !== userId);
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
  reset(): void {
    this.traces = [];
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
      };
      // trace.id = run.id makes the mirror idempotent (Langfuse upserts by id) and
      // gives deleteTraces a stable handle. Cost + duration ride a nested generation
      // observation — the only place Langfuse's cost/latency dashboards read them.
      const startMs = Date.parse(run.createdAt);
      const endTime = Number.isFinite(startMs)
        ? new Date(startMs + (run.durationMs ?? 0)).toISOString()
        : run.createdAt;
      const batch: unknown[] = [
        {
          id: `${run.id}-trace`,
          type: "trace-create",
          timestamp: run.createdAt,
          body: {
            id: run.id,
            name: run.task,
            userId: run.userId,
            // The trace carries the AUTHORITATIVE run time, not ingestion time — so
            // Langfuse dashboards show when the task actually ran, and retention-by-age
            // (`pruneTracesOlderThan` → `toTimestamp`) prunes on real run age. Without
            // this, Langfuse stamps every trace at ingestion, and the age window can't
            // see a run's true timestamp.
            timestamp: run.createdAt,
            input: run.input,
            output: run.output,
            metadata,
          },
        },
        {
          id: `${run.id}-gen`,
          type: "generation-create",
          timestamp: run.createdAt,
          body: {
            id: `${run.id}-gen`,
            traceId: run.id,
            name: run.task,
            model: run.model,
            input: run.input,
            output: run.output,
            startTime: run.createdAt,
            endTime,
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

  async deleteTraces(userId: string): Promise<TraceDeleteResult> {
    // Unconfigured = there is no derived copy to erase, so the obligation is met.
    if (!this.configured) return { complete: true, found: 0 };
    // R15b per-user erase: page every trace tagged with this userId, then queue delete.
    return this.deleteByFilter(`userId=${encodeURIComponent(userId)}`, "prompt.langfuse.deleteTraces", {
      userId,
    });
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
