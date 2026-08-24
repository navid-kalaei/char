import {
  pgTable,
  index,
  uniqueIndex,
  check,
  uuid,
  text,
  integer,
  boolean,
  jsonb,
  bigint,
  timestamp,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
// The closed outcome set is single-sourced in the task registry (fragility rule 5):
// the TS union, the drizzle column `enum`, and the DB CHECK below all derive from
// ONE list, so adding an outcome is a one-line change with no parallel edits to drift.
import { TASK_OUTCOMES, TASK_FAILURE_CODES, PROMPT_AUDIT_ACTIONS } from "@/lib/prompts/tasks";

// Managed prompt store (docs/archive/prompt-management/prompt-store.md §1) — the app-side
// spine for runtime-editable LLM "task" prompts. Postgres is the AUTHORITATIVE
// system of record (the adopted platform trace is a derived, rebuildable view).
//
// `llm_prompt`  — append-only prompt versions; exactly one active per (task, variant).
// `llm_task_run`— per-execution trace + outcome (written by the executor, iteration 2).
//
// `variant` is schema-anticipation for E8 (multi-variant templates); only 'default'
// exists in v1 (no variant UI). The partial unique index keys on (task, variant) so
// the "one active version per task" invariant already tolerates future variants.

export const llmPrompt = pgTable(
  "llm_prompt",
  {
    id: uuid().primaryKey().defaultRandom().notNull(),
    // Closed set mirroring the LlmTask union — validated in code at every boundary
    // (API / DB-readback / boot); NOT enforced by a DB CHECK, since the app layer is
    // the only writer and a DB-side list would mean a migration per new task.
    task: text().notNull(),
    variant: text().default("default").notNull(),
    // Monotonic per (task) — UNIQUE(task, version). A new edit inserts a new row
    // (never an UPDATE): the character-revisions immutable-snapshot pattern.
    version: integer().notNull(),
    template: text().notNull(),
    // Managed catalog model id this version runs on (D5) + its ordered failover chain
    // (R8, zero or more). Prompt+model activate and roll back together.
    model: text().notNull(),
    fallbackModels: jsonb("fallback_models").$type<string[]>().default([]).notNull(),
    description: text().default("").notNull(),
    notes: text(),
    active: boolean().default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    // Admin user id who created this version; NULL for the code-shipped seed row.
    createdBy: text("created_by"),
  },
  (t) => [
    // Monotonic version per task.
    uniqueIndex("llm_prompt_task_version_uq").on(t.task, t.version),
    // The activation-uniqueness invariant: at most one active row per (task, variant),
    // enforced as a partial unique index — "two active versions" is a constraint
    // violation, not an app-code promise. E8 keys it on variant up front.
    uniqueIndex("llm_prompt_active_uq")
      .on(t.task, t.variant)
      .where(sql`active`),
  ],
);

export const llmTaskRun = pgTable(
  "llm_task_run",
  {
    id: uuid().primaryKey().defaultRandom().notNull(),
    /** The humane short ref (§10 A2) — the ONLY form of this row's id that
     *  reaches a client. The wand hands it back to `PATCH
     *  /api/tasks/generations`; the uuid PK stays internal. */
    shortId: text("short_id").notNull(),
    // Isolation rule 6: every read/write scoped by user_id (a task always runs on the
    // owner's own data, so the editor of a generated artifact is the row's user).
    userId: text("user_id").notNull(),
    task: text().notNull(),
    // The exact prompt version used (hence the exact template + model pairing).
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => llmPrompt.id),
    // The model that ACTUALLY answered — differs from the version's primary when a
    // fallback served, so fallback usage needs no extra column (R8).
    model: text().notNull(),
    // One group per user request; attempts (original + regenerations) share it.
    groupId: uuid("group_id").notNull(),
    attempt: integer().notNull(),
    input: text().notNull(),
    // Written when known: output + cost + duration on a completed call; NULL on a hard
    // failure that still logs the attempt. `enum` on outcome is TS-only metadata (the
    // closed set is enforced by the named CHECK below).
    output: text(),
    costMicro: bigint("cost_micro", { mode: "number" }),
    durationMs: integer("duration_ms"),
    // WHY a run produced nothing (NULL on a run that produced output). Without
    // this, a failed run and an abandoned one are the same row — output NULL,
    // outcome NULL — so a model that times out on every call hides inside the
    // "unresolved" bucket of /admin/analytics instead of showing as a failure.
    // `enum` is TS-only narrowing (no DB CHECK — same reasoning as `task`: the
    // app is the only writer and a CHECK means a migration per new code).
    failureCode: text("failure_code", { enum: TASK_FAILURE_CODES }),
    // One short, SECRET-REDACTED line per attempted model ("char-prime: timeout
    // after 60.0s") — the fallback chain's story, which a single code can't tell.
    // Never user content: only model ids, codes, and durations.
    failureDetail: text("failure_detail"),
    outcome: text({ enum: TASK_OUTCOMES }),
    // The validated render variables this run executed with (playground replay:
    // an admin re-runs an edited template against a REAL past input). Nullable —
    // rows predating the column stay reference-only. Raw user content, so it is
    // only ever revealed through the R15 audit-logged runs endpoint.
    variables: jsonb().$type<Record<string, unknown>>(),
    // When outcome = 'edited': the text the user actually kept (diff vs output).
    finalText: text("final_text"),
    outcomeAt: timestamp("outcome_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    // One row per attempt in a request chain — a double-submit collides here (R20).
    uniqueIndex("llm_task_run_group_attempt_uq").on(t.groupId, t.attempt),
    uniqueIndex("llm_task_run_short_id_uq").on(t.shortId),
    index("llm_task_run_user_idx").on(t.userId),
    // Per-version analytics (GROUP BY prompt_id per task) + cascade-delete scans.
    index("llm_task_run_task_prompt_idx").on(t.task, t.promptId),
    // Retention prune walks created_at (iteration 5).
    index("llm_task_run_created_idx").on(t.createdAt),
    // Derived from TASK_OUTCOMES (trusted compile-time constants → sql.raw is safe);
    // byte-identical to the seed migration, so this refactor emits no new migration.
    check(
      "llm_task_run_outcome_chk",
      sql.raw(`outcome IS NULL OR outcome IN (${TASK_OUTCOMES.map((o) => `'${o}'`).join(",")})`),
    ),
  ],
);

// Outstanding per-user trace-erasure obligations (R15b re-drive, sweep #11).
//
// The Postgres `llm_task_run` delete is authoritative and synchronous, but clearing
// the DERIVED platform copy (Langfuse) is network work under a wall-clock budget: it
// can stop short, or the platform can be down. The account row is already gone by
// then, so without this table NOTHING re-drives the erasure — the traces would linger
// until the age-based prune (RAW_BODY_RETENTION_DAYS). A row is written BEFORE the
// first attempt and deleted only on VERIFIED completion (an enumeration pass that ran
// to completion and found zero matching traces); the daily retention sweep drains it.
//
// Holds an opaque user id only — no content, no email (that lives in the
// deleted_account_audit tombstone).
export const pendingTraceErasure = pgTable(
  "pending_trace_erasure",
  {
    userId: text("user_id").primaryKey().notNull(),
    // WHICH sink holds the copy this obligation is about (`PlatformKind`). Only a
    // drain running on the same sink may discharge the row: FakePlatform has no
    // durable copy and reports "nothing found" for everyone, so without this stamp a
    // langfuse→fake flip would silently certify erasures that never happened.
    // Defaults to 'fake' — matching the CHAR_PROMPT_PLATFORM default, so rows written
    // before this column existed are attributed to the sink that was actually live.
    platform: text().default("fake").notNull(),
    // Incremented BEFORE each attempt, so a crash mid-attempt still counts it.
    attempts: integer().default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    // The drain orders by least-recently-attempted (NULLS FIRST = never attempted).
    index("pending_trace_erasure_attempt_idx").on(t.lastAttemptAt),
  ],
);

// Admin prompt-playground test runs — one row per test execution of a (template,
// model) pair from /admin/prompts/[task]. Doubles as the ACTIVATION GATE's
// evidence: a version may only go live when a row with the same template hash +
// model passed the task's output contract. Keyed by template SHA-256, not
// prompt id, because tests run BEFORE the draft is saved. Platform-paid spend
// (dedicated test API key); its usage_event twin carries task='prompt_playground'.
export const llmPromptTestRun = pgTable(
  "llm_prompt_test_run",
  {
    id: uuid().primaryKey().defaultRandom().notNull(),
    task: text().notNull(),
    // sha256 hex of the exact template text tested (trimmed, as saved).
    templateSha256: text("template_sha256").notNull(),
    // Branded catalog model id the test ran against.
    model: text().notNull(),
    // The variables the test executed with (canned sample / replayed run / hand-edited).
    variables: jsonb().$type<Record<string, unknown>>().notNull(),
    output: text(),
    // Output satisfied the task's output contract (the activation gate's predicate).
    passed: boolean().default(false).notNull(),
    failureDetail: text("failure_detail"),
    costMicro: bigint("cost_micro", { mode: "number" }),
    durationMs: integer("duration_ms"),
    // The backend that actually served: provider id + real upstream model id.
    provider: text(),
    servedModel: text("served_model"),
    // Admin who ran the test — verified session only.
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    // The activation gate's lookup: passed test for (task, template hash, model).
    index("llm_prompt_test_run_gate_idx").on(t.task, t.templateSha256, t.model),
    index("llm_prompt_test_run_created_idx").on(t.createdAt),
  ],
);

// Flow-playground runs (slice 2) — one row per multi-stage test run from
// /admin/prompts/flows. The row IS the job (portrait-batch pattern, minus
// lease/retry — a detached in-process kick executes it; a row stuck 'running'
// past the staleness cutoff reads as failed in views). `arms` accumulates
// per-arm per-stage results as they land, so a polling client sees progress.
// Stage executions ALSO write ordinary llm_prompt_test_run rows via
// runPlaygroundTest — that, not this row, is the activation gate's evidence.
// Rendered test images ride INSIDE `arms` as data-URLs — never generated_image
// or R2, so flow tests can't pollute the library/provenance.
// ponytail: results jsonb can reach a few MB with a rendered image; fine for an
// admin tool — move bytes to R2 keyed off this row if runs ever multiply.
export const llmFlowRun = pgTable(
  "llm_flow_run",
  {
    id: uuid().primaryKey().defaultRandom().notNull(),
    // 'creator_build' | 'image_chain' | 'studio_conversation' (closed set in
    // flow-playground.ts; app-only writer, no CHECK — the `task` reasoning).
    flow: text().notNull(),
    inputs: jsonb().$type<Record<string, unknown>>().notNull(),
    status: text({ enum: ["running", "done", "failed"] }).notNull().default("running"),
    arms: jsonb().$type<unknown[]>().default([]).notNull(),
    failure: text(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("llm_flow_run_creator_idx").on(t.createdBy, t.createdAt)],
);

// Prompt-operation + raw-content-access audit trail (R16 + R15). Append-only, in
// the immutable-history spirit of the whole feature: every activation and rollback
// records WHO + WHEN (R16 — activations change production behaviour and must be
// reconstructable after an incident), and every admin reveal of raw run input/output
// records the access (R15 minimal-visibility). One small table serves both; the
// authoritative `llm_prompt`/`llm_task_run` rows are never mutated to log an event.
export const llmPromptAudit = pgTable(
  "llm_prompt_audit",
  {
    id: uuid().primaryKey().defaultRandom().notNull(),
    // The admin who performed the action — from the verified session only (never a
    // request field). R16 "who".
    actorUserId: text("actor_user_id").notNull(),
    // Closed set (PROMPT_AUDIT_ACTIONS); `enum` is TS metadata, the CHECK below is
    // the DB guard (both derived from ONE list, fragility rule 5).
    action: text({ enum: PROMPT_AUDIT_ACTIONS }).notNull(),
    task: text().notNull(),
    // The version activated (activate/rollback); NULL for a view_runs access record.
    promptId: uuid("prompt_id").references(() => llmPrompt.id),
    // Context (e.g. {version, previousVersion} on activate, {runCount} on view_runs).
    detail: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(), // R16 "when"
  },
  (t) => [
    // The audit trail is read per task, newest first.
    index("llm_prompt_audit_task_idx").on(t.task, t.createdAt),
    check(
      "llm_prompt_audit_action_chk",
      sql.raw(`action IN (${PROMPT_AUDIT_ACTIONS.map((a) => `'${a}'`).join(",")})`),
    ),
  ],
);
