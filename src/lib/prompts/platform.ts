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
import { db } from "@/db/index";
import { llmPrompt } from "@/db/schema";
import {
  assertLlmTask,
  fallbackModelsSchema,
  type LlmTask,
} from "@/lib/prompts/tasks";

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
   *  platform-selection disqualifier, so every adapter must implement it. */
  deleteTraces(userId: string): Promise<void>;
}

/**
 * Deterministic, zero-spend test double for the external platform. `getActive`
 * reads the authoritative Postgres active row (validating the closed-set `task`
 * and the `fallback_models` jsonb at the DB-readback boundary, fragility rule 4);
 * `writeTrace` appends to a bounded in-process ring so tests can assert on the
 * derived view without any network I/O.
 */
export class FakePlatform implements PromptPlatform {
  private traces: TaskRunTrace[] = [];
  private static readonly MAX_TRACES = 1000;

  async getActive(task: LlmTask, variant = "default"): Promise<ActivePrompt | null> {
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

  async writeTrace(run: TaskRunTrace): Promise<void> {
    this.traces.push(run);
    if (this.traces.length > FakePlatform.MAX_TRACES) {
      this.traces.splice(0, this.traces.length - FakePlatform.MAX_TRACES);
    }
  }

  async deleteTraces(userId: string): Promise<void> {
    this.traces = this.traces.filter((t) => t.userId !== userId);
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

// The active platform. FakePlatform is the only implementation in v1; iteration 6
// swaps in the real SDK-backed one here (env-selected) without touching callers.
let platform: PromptPlatform = new FakePlatform();

export function getPromptPlatform(): PromptPlatform {
  return platform;
}

/** Override the platform (tests only — e.g. to assert `writeTrace` wiring). */
export function setPromptPlatform(p: PromptPlatform): void {
  platform = p;
}
