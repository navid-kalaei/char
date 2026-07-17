// The LLM "task" registry — the single closed set of managed task-prompt names,
// their zod validator, and each task's full contract: seed template/model (R9:
// zero manual DB setup), the variables schema, the output contract, the failure
// policy (D7), the outcome mode, and the per-task output token cap (R18). ONE
// constant array is the source of truth (fragility rules 3/5); everything — the
// TS union, the zod schema, the seed/def map — derives from it, so a typo is a
// compile error and an unknown task name never becomes a row.

import { z } from "zod";

/** The closed set of managed task prompts. Add a task here (one line) + a def
 *  below; the union, the validator, and the def-completeness check all follow. */
export const LLM_TASKS = ["enhance_description"] as const;

export type LlmTask = (typeof LLM_TASKS)[number];

/** API boundary: request bodies naming a task parse with this (via readJsonBody) —
 *  an unknown task is a 400, never a row. */
export const llmTaskSchema = z.enum(LLM_TASKS);

/** DB-readback + boot boundaries (fragility rules 4/7): a `task` value coming back
 *  from the store — or asserted at boot — that isn't a known task throws LOUD with
 *  context, never leaks through as a silent stale/unknown prompt. */
export function assertLlmTask(value: unknown, where: string): LlmTask {
  const r = llmTaskSchema.safeParse(value);
  if (!r.success) {
    throw new Error(
      `Unknown LLM task ${JSON.stringify(value)} at ${where} (known: ${LLM_TASKS.join(", ")})`,
    );
  }
  return r.data;
}

/** The ordered fallback-model chain read back from `fallback_models` jsonb — zero
 *  or more managed catalog ids (R8). A malformed stored value fails the readback
 *  boundary (fragility rule 4) rather than being coerced. */
export const fallbackModelsSchema = z.array(z.string());

/** Per-task failure policy (D7): a user-facing artifact fails LOUD with a visible
 *  error; an in-pipeline task falls back to a deterministic default rather than
 *  break a chat turn. Only `fail_loud` is used in v1 (the single artifact task). */
export type FailurePolicy = "fail_loud" | "deterministic_fallback";

/** Outcome mode: an `artifact` task records an Accept/Regenerate/Edit outcome on
 *  its run row (wired by the wand UI, iteration 3); a `silent` task never does. */
export type OutcomeMode = "artifact" | "silent";

/** The closed outcome set (D6/R5) — mirrors the `llm_task_run.outcome` enum + CHECK
 *  in db/schema/prompts.ts. One source for the API + write boundaries; the wand's
 *  three controls map onto it (Accept→accepted, Regenerate→regenerated on the prior
 *  attempt, Edit-then-accept→edited, dismiss/abandon→rejected). */
export const TASK_OUTCOMES = ["accepted", "regenerated", "edited", "rejected"] as const;
export type TaskOutcome = (typeof TASK_OUTCOMES)[number];
export const taskOutcomeSchema = z.enum(TASK_OUTCOMES);

/** The closed set of prompt-admin audit actions (R16 prompt-operation trail +
 *  R15 raw-content access log) — mirrors `llm_prompt_audit.action` (one source,
 *  fragility rule 5). `activate`/`rollback` change production behaviour; `view_runs`
 *  records an admin revealing raw user input/output (R15 minimal-visibility). */
export const PROMPT_AUDIT_ACTIONS = ["activate", "rollback", "view_runs"] as const;
export type PromptAuditAction = (typeof PROMPT_AUDIT_ACTIONS)[number];

/** A registered task: its code-shipped seed (version 1, active) PLUS the runtime
 *  contract the executor enforces. `variables` is validated before substitution;
 *  `untrusted` keys are fenced (R14) + input-clamped (R18); `output` validates the
 *  model's answer (a task's output contract). */
export interface TaskDef {
  // ── seed (inserted as version 1, active, only if the task has no rows) ──
  template: string;
  /** Managed catalog model id this version runs on (D5). A sensible default only;
   *  the admin editor (iteration 4) owns real model configuration. */
  model: string;
  /** Ordered failover chain (R8) — empty by default. */
  fallbackModels: string[];
  /** Admin-facing "what this prompt is for" (R3). */
  description: string;
  // ── runtime contract (enforced by the executor, iteration 2) ──
  /** zod schema for the render variables — validated before substitution (R7). */
  variables: z.ZodTypeAny;
  /** Variable keys whose values are untrusted user text: fenced (R14, never
   *  interpretable as instructions) + token-clamped (R18) before rendering. */
  untrusted: readonly string[];
  /** The model's answer must satisfy this (the task's output contract); a failure
   *  is treated as a failed generation under the failure policy. */
  output: z.ZodType<string>;
  failurePolicy: FailurePolicy;
  outcomeMode: OutcomeMode;
  /** Explicit output token cap (R18 cost bound), sized per task. */
  outputTokenCap: number;
}

/** The registry, one entry per task (the Record type forces completeness — a new
 *  task with no def is a compile error). {{name}}/{{description}} are dumb-
 *  substitution placeholders (D4). */
export const TASK_DEFS: Record<LlmTask, TaskDef> = {
  enhance_description: {
    template: [
      "You are helping an author improve a character description for a roleplay chat character.",
      "",
      "Rewrite and enhance the description below. Preserve the character's core traits, name, and voice; improve vividness, clarity, and specificity. Do not invent contradicting facts. Return ONLY the improved description, with no preamble or commentary.",
      "",
      "Character name: {{name}}",
      "",
      "Current description:",
      "{{description}}",
    ].join("\n"),
    model: "char-prime",
    fallbackModels: [],
    description: "Rewrite and enhance a character description from the author's draft.",
    // A name may be blank (an unnamed draft); a description must exist to enhance.
    variables: z.object({
      name: z.string().max(200).default(""),
      description: z.string().min(1).max(50_000),
    }),
    untrusted: ["name", "description"],
    output: z.string().trim().min(1),
    failurePolicy: "fail_loud",
    outcomeMode: "artifact",
    outputTokenCap: 1024,
  },
};

/** Back-compat alias for the boot seed (prompt-store.ts reads only the seed
 *  fields — template/model/fallbackModels/description, a subset of TaskDef). */
export const TASK_SEEDS = TASK_DEFS;
