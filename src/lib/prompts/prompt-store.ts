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

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { llmPrompt, llmPromptAudit } from "@/db/schema";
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

// ── code-seed sync (the prompt "migration" mechanism) ────────────────────────

/** Audit actor for machine-driven activations — renders as-is in /admin/prompts. */
const SYNC_ACTOR = "system:prompt-sync";

export interface SyncResult {
  /** Tasks that had no rows and were seeded as version 1, active. */
  seeded: LlmTask[];
  /** Tasks whose active prompt was moved forward to the code seed. */
  synced: LlmTask[];
  /** Tasks where the code seed differs but the ACTIVE version is admin-authored —
   *  never auto-clobbered. The code seed is saved as an inactive draft; the
   *  operator activates (or ignores) it in /admin/prompts. */
  held: { task: LlmTask; draftVersion: number }[];
  /** Tasks whose sync transaction threw — isolated per task so one bad task never
   *  blocks the rest from seeding (the boot caller reports these). */
  errors: { task: LlmTask; error: unknown }[];
  unknownTasks: string[];
  missingActive: LlmTask[];
}

/** The equality key for "is this row the code seed?". `description` and `notes`
 *  are deliberately excluded (admin drafts leave description '', seeds don't),
 *  and templates compare trimmed because saveDraftVersion trims. */
export function seedContentKey(template: string, model: string, fallbackModels: string[]): string {
  return JSON.stringify([template.trim(), model, fallbackModels]);
}

/**
 * Idempotent code→DB prompt sync — `seedPromptsIfAbsent` plus PROPAGATION of
 * template/model changes to already-seeded databases (the documented trap in
 * docs/architecture/prompts.md: absent-only seeding ships a template fix only
 * to fresh DBs). Runs at boot on every environment and via `npm run
 * prompts:sync`; per task, ONE advisory-locked transaction (the same
 * `llm_prompt:<task>` key the admin editor locks):
 *
 *   no rows                         → seed v1 active (unchanged behavior)
 *   active content == code seed    → no-op (idempotence; also covers an admin
 *                                     having applied the code template by hand)
 *   else                            → find-or-append a code-authored version
 *                                     (createdBy NULL) matching the seed, then
 *     active is code-authored/none  → activate it (audited, actor "system:…")
 *     active is admin-authored      → HOLD: keep it as an inactive draft and
 *                                     report — admin edits are never clobbered.
 *
 * Every branch is a pure function of (DB state, code seeds): re-runs are no-ops
 * with zero version churn. Cross-replica: activation flips the active row id,
 * so every replica converges within the resolver TTL (≤5 s).
 */
export async function syncPrompts(
  seeds: Partial<Record<LlmTask, { template: string; model: string; fallbackModels: string[]; description: string }>> = TASK_SEEDS,
  opts: { dryRun?: boolean } = {},
): Promise<SyncResult> {
  const seeded: LlmTask[] = [];
  const synced: LlmTask[] = [];
  const held: { task: LlmTask; draftVersion: number }[] = [];
  const errors: { task: LlmTask; error: unknown }[] = [];

  for (const task of LLM_TASKS) {
    const seed = seeds[task];
    if (!seed) continue;

    let outcome: { kind: "seeded" | "noop" | "synced" } | { kind: "held"; draftVersion: number };
    try {
      const seedKey = seedContentKey(seed.template, seed.model, seed.fallbackModels);
      outcome = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`llm_prompt:${task}`}, 0))`,
      );

      // ALL variants of the task: UNIQUE(task, version) spans variants, so the
      // next version number must be computed across them — a non-default-variant
      // row otherwise makes the insert below violate llm_prompt_task_version_uq.
      const rows = await tx
        .select({
          id: llmPrompt.id,
          variant: llmPrompt.variant,
          version: llmPrompt.version,
          template: llmPrompt.template,
          model: llmPrompt.model,
          fallbackModels: llmPrompt.fallbackModels,
          active: llmPrompt.active,
          createdBy: llmPrompt.createdBy,
        })
        .from(llmPrompt)
        .where(eq(llmPrompt.task, task))
        .orderBy(desc(llmPrompt.version));
      const nextVersion = (rows[0]?.version ?? 0) + 1;
      const defaultRows = rows.filter((r) => r.variant === DEFAULT_VARIANT);

      // 1. Fresh task → seed active, exactly like seedPromptsIfAbsent (version 1
      // unless a stray non-default-variant row already claimed it).
      if (defaultRows.length === 0) {
        if (!opts.dryRun) {
          await tx.insert(llmPrompt).values({
            task,
            variant: DEFAULT_VARIANT,
            version: nextVersion,
            template: seed.template,
            model: seed.model,
            fallbackModels: seed.fallbackModels,
            description: seed.description,
            active: true,
            createdBy: null,
          });
        }
        return { kind: "seeded" as const };
      }

      const active = defaultRows.find((r) => r.active) ?? null;
      const rowKey = (r: { template: string; model: string; fallbackModels: string[] }) =>
        seedContentKey(r.template, r.model, r.fallbackModels);

      // 2. Active already IS the code seed (whoever authored it) → done.
      if (active && rowKey(active) === seedKey) return { kind: "noop" as const };

      // 3. Find-or-append the code-authored candidate matching the seed.
      let candidate =
        defaultRows.find((r) => r.createdBy === null && rowKey(r) === seedKey) ?? null;
      if (!candidate) {
        if (opts.dryRun) {
          // Report as if appended; activation decision still computed below.
          candidate = { id: "", variant: DEFAULT_VARIANT, version: nextVersion, template: seed.template, model: seed.model, fallbackModels: seed.fallbackModels, active: false, createdBy: null };
        } else {
          const inserted = await tx
            .insert(llmPrompt)
            .values({
              task,
              variant: DEFAULT_VARIANT,
              version: nextVersion,
              template: seed.template,
              model: seed.model,
              fallbackModels: seed.fallbackModels,
              description: seed.description,
              notes: "code-seed sync",
              active: false,
              createdBy: null,
            })
            .returning({ id: llmPrompt.id, version: llmPrompt.version });
          const row = inserted[0];
          if (!row) throw new Error(`prompt sync: insert returned no row for ${task}`);
          candidate = { ...row, variant: DEFAULT_VARIANT, template: seed.template, model: seed.model, fallbackModels: seed.fallbackModels, active: false, createdBy: null };
        }
      }

      // 5. Admin-authored active with different content → HOLD (draft stays).
      if (active && active.createdBy !== null) {
        return { kind: "held" as const, draftVersion: candidate.version };
      }

      // 4. Code-authored active (or none) → activate the candidate, audited.
      if (!opts.dryRun) {
        await tx
          .update(llmPrompt)
          .set({ active: false })
          .where(
            and(eq(llmPrompt.task, task), eq(llmPrompt.variant, DEFAULT_VARIANT), eq(llmPrompt.active, true)),
          );
        await tx.update(llmPrompt).set({ active: true }).where(eq(llmPrompt.id, candidate.id));
        await tx.insert(llmPromptAudit).values({
          actorUserId: SYNC_ACTOR,
          action: "activate",
          task,
          promptId: candidate.id,
          detail: { sync: true, version: candidate.version, previousVersion: active?.version ?? null },
        });
      }
      return { kind: "synced" as const };
      });
    } catch (error) {
      // Per-task isolation: one failing task must never block the rest from
      // seeding (an aborted all-or-nothing sync is how a fresh env ends up with
      // ZERO prompts). Collected for the caller to report.
      errors.push({ task, error });
      continue;
    }

    if (outcome.kind === "seeded") seeded.push(task);
    else if (outcome.kind === "synced") synced.push(task);
    else if (outcome.kind === "held") held.push({ task, draftVersion: outcome.draftVersion });
  }

  // Same drift reporting boundary as the seed.
  const distinct = await db.selectDistinct({ task: llmPrompt.task }).from(llmPrompt);
  const known = new Set<string>(LLM_TASKS);
  const unknownTasks = distinct.map((r) => r.task).filter((t) => !known.has(t));
  const activeRows = await db
    .select({ task: llmPrompt.task })
    .from(llmPrompt)
    .where(and(inArray(llmPrompt.task, [...LLM_TASKS]), eq(llmPrompt.active, true)));
  const haveActive = new Set(activeRows.map((r) => r.task));
  const missingActive = LLM_TASKS.filter((t) => !haveActive.has(t));

  if (seeded.length || synced.length) reloadPrompts();
  return { seeded, synced, held, errors, unknownTasks, missingActive };
}
