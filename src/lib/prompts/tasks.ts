// The LLM "task" registry — the single closed set of managed task-prompt names,
// their zod validator, and the code-shipped seed defaults (R9: zero manual DB
// setup). ONE constant array is the source of truth (fragility rules 3/5);
// everything — the TS union, the zod schema, the seed map — derives from it, so a
// typo is a compile error and an unknown task name never becomes a row.
//
// Iteration 1 registers the task NAME + its seed template/model only. The full
// per-task contract (zod variables schema, output contract, failure policy,
// outcome mode) lands with the executor in iteration 2 — this file is where those
// fields will hang off each task.

import { z } from "zod";

/** The closed set of managed task prompts. Add a task here (one line) + a seed
 *  below; the union, the validator, and the seed-completeness check all follow. */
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

/** A code-shipped default for a task's initial prompt version (version 1, active),
 *  seeded only if the task has no rows yet. */
export interface TaskSeed {
  template: string;
  /** Managed catalog model id (D5). This is a sensible default only; the admin
   *  editor (iteration 4) owns real model configuration, and execution wiring is
   *  iteration 2 — nothing runs against this value in iteration 1. */
  model: string;
  /** Ordered failover chain (R8) — empty by default. */
  fallbackModels: string[];
  /** Admin-facing "what this prompt is for" (R3). */
  description: string;
}

/** Seed defaults, one per task (the Record type forces completeness — a new task
 *  with no seed is a compile error). {{name}}/{{description}} are dumb-substitution
 *  placeholders (D4); their formal zod variables schema arrives with the executor. */
export const TASK_SEEDS: Record<LlmTask, TaskSeed> = {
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
  },
};
