// Runtime resolution + boot seeding for managed task prompts. Postgres `llm_prompt`
// is the authoritative store; this resolver serves its active row to task features
// with a short-TTL cross-replica freshness probe, and fails LOUD rather than ever
// falling back to a stale or hard-coded prompt (fragility rule 7 / C6).
//
// Freshness probe (the relational analog of char-catalog's `updated_at` probe):
// the active row's IDENTITY is the freshness token. For an append-only table where
// activation is a flag flip, the active row's `id` changes exactly when the active
// prompt for a (task, variant) changes — a new version activated, or a rollback to
// an older one — so it needs no redundant `updated_at` column to keep in sync. An
// admin edit on one replica is live on every replica within RELOAD_TTL_MS.
//
// The full prompt is fetched through the PromptPlatform seam (`getActive`) so the
// iteration-6 swap to a real platform touches only that adapter; the probe stays a
// Postgres concern (the authoritative spine is built regardless of platform).

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { llmPrompt } from "@/db/schema";
import { numEnv } from "@/lib/env-flags";
import { getPromptPlatform, type ActivePrompt } from "@/lib/prompts/platform";
import { LLM_TASKS, TASK_SEEDS, type LlmTask } from "@/lib/prompts/tasks";

const RELOAD_TTL_MS = numEnv(process.env.CHAR_PROMPT_RELOAD_TTL_MS, 5000);
const DEFAULT_VARIANT = "default";

interface CacheEntry {
  /** The active row's id — the freshness token. */
  token: string;
  value: ActivePrompt;
  lastCheckAt: number;
}
const cache = new Map<string, CacheEntry>();

function cacheKey(task: LlmTask, variant: string): string {
  return `${task}::${variant}`;
}

/** The active row's id for (task, variant), or null when none is active. A cheap
 *  indexed lookup (the partial unique index backs it). A DB error propagates —
 *  fail-loud, never a silent stale serve. */
async function probeActiveToken(task: LlmTask, variant: string): Promise<string | null> {
  const rows = await db
    .select({ id: llmPrompt.id })
    .from(llmPrompt)
    .where(
      and(eq(llmPrompt.task, task), eq(llmPrompt.variant, variant), eq(llmPrompt.active, true)),
    )
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * The active prompt for a task. Throws when the store is unreachable or the task
 * has no active row (C6: never a silent fallback to a stale/hard-coded prompt).
 *
 * Warm within the TTL → cache, no query. Past the TTL → one cheap token probe;
 * unchanged → serve cache; changed → fetch the full row through the platform seam.
 */
export async function getActivePrompt(
  task: LlmTask,
  variant: string = DEFAULT_VARIANT,
): Promise<ActivePrompt> {
  const key = cacheKey(task, variant);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && now - cached.lastCheckAt < RELOAD_TTL_MS) return cached.value;

  const token = await probeActiveToken(task, variant);
  if (token === null) {
    cache.delete(key);
    throw new Error(`No active prompt for task "${task}" (variant "${variant}").`);
  }
  if (cached && cached.token === token) {
    cached.lastCheckAt = now;
    return cached.value;
  }

  const value = await getPromptPlatform().getActive(task, variant);
  if (!value) {
    // The active row vanished between probe and fetch (a concurrent deactivation).
    cache.delete(key);
    throw new Error(`No active prompt for task "${task}" (variant "${variant}").`);
  }
  cache.set(key, { token: value.id, value, lastCheckAt: now });
  return value;
}

/** Drop the cache so the next resolve re-probes — used by tests and (iteration 4)
 *  every admin edit after it writes a new active version. */
export function reloadPrompts(): void {
  cache.clear();
}

export interface SeedResult {
  /** Tasks that had no rows and were seeded as version 1, active. */
  seeded: LlmTask[];
  /** `task` values present in the DB that are NOT in LLM_TASKS (registry drift —
   *  warned, never silently served). */
  unknownTasks: string[];
  /** Known tasks left with no active row after seeding (a real health problem;
   *  getActivePrompt fails loud on use). */
  missingActive: LlmTask[];
}

/**
 * Idempotent boot seed (R9, the char_catalog `seedCatalogIfAbsent` pattern): for
 * each registered task with NO rows, insert its code default as version 1, active.
 * Absent-only + advisory-locked per task, so concurrent boots seed exactly once and
 * an admin's later edits are never clobbered. Also the boot validation boundary: it
 * reports registry drift (unknown-task rows) and any known task missing an active
 * row. Never throws on drift — surfaces it for the log; the resolver is the loud gate.
 */
export async function seedPromptsIfAbsent(): Promise<SeedResult> {
  const seeded: LlmTask[] = [];
  for (const task of LLM_TASKS) {
    const seed = TASK_SEEDS[task];
    const didSeed = await db.transaction(async (tx) => {
      // Serialize concurrent boots on this task — and, via the SAME key, against
      // admin writes (admin-prompts.ts `lockTask`), so a first-ever seed and a
      // concurrent draft-save can't both compute version 1 (cross-process, releases
      // at COMMIT). The UNIQUE(task, version) index is the hard backstop regardless.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`llm_prompt:${task}`}, 0))`,
      );
      const existing = await tx
        .select({ id: llmPrompt.id })
        .from(llmPrompt)
        .where(and(eq(llmPrompt.task, task), eq(llmPrompt.variant, DEFAULT_VARIANT)))
        .limit(1);
      if (existing[0]) return false; // already has rows — never resurrect a version
      await tx.insert(llmPrompt).values({
        task,
        variant: DEFAULT_VARIANT,
        version: 1,
        template: seed.template,
        model: seed.model,
        fallbackModels: seed.fallbackModels,
        description: seed.description,
        active: true,
        createdBy: null,
      });
      return true;
    });
    if (didSeed) seeded.push(task);
  }

  // Boot validation boundary: report drift in both directions.
  const distinct = await db.selectDistinct({ task: llmPrompt.task }).from(llmPrompt);
  const known = new Set<string>(LLM_TASKS);
  const unknownTasks = distinct.map((r) => r.task).filter((t) => !known.has(t));

  const activeRows = await db
    .select({ task: llmPrompt.task })
    .from(llmPrompt)
    .where(and(inArray(llmPrompt.task, [...LLM_TASKS]), eq(llmPrompt.active, true)));
  const haveActive = new Set(activeRows.map((r) => r.task));
  const missingActive = LLM_TASKS.filter((t) => !haveActive.has(t));

  if (seeded.length) reloadPrompts();
  return { seeded, unknownTasks, missingActive };
}
