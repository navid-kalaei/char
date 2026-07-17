// Prompt-management analytics (R6 + R22) for the /admin/analytics "Prompts" tab.
// Dependency-free SQL over the authoritative Postgres run log (llm_task_run) joined
// to the prompt versions (llm_prompt), plus the behavioral funnel over the shared
// analytics_event sink. Admin-only + read-only (the page gates the caller).
//
// R6 — per task, per prompt-VERSION (GROUP BY prompt_id): outcome distribution +
//      acceptance rate, mean cost, and latency (mean + p95 duration_ms) split by the
//      model that actually answered.
// R22 — the feature-adoption funnel: wand shown -> clicked -> generation shown ->
//      accepted / abandoned (a DIFFERENT question than prompt quality; the run log
//      answers quality, these events answer adoption).

import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { asNumOr0 as num } from "@/db/coerce";
import { rangeSql, type Range } from "@/lib/analytics/admin-analytics";
import { PROMPT_FUNNEL_EVENTS } from "@/lib/analytics/prompt-funnel-events";
import { TASK_OUTCOMES, type TaskOutcome } from "@/lib/prompts/tasks";

export { PROMPT_FUNNEL_EVENTS };

export interface LatencyByModel {
  model: string;
  runs: number;
  meanMs: number;
  p95Ms: number;
}

export interface PromptVersionStats {
  task: string;
  promptId: string;
  version: number;
  /** The version's designated primary model (from llm_prompt). */
  primaryModel: string;
  active: boolean;
  runs: number;
  /** One count per TaskOutcome (Record-typed so a new outcome is a COMPILE error
   *  here, mirroring the schema's single-source promise), plus `unresolved` — the
   *  outcome-still-NULL bucket (in-flight or abandoned before a PATCH; V1: reject). */
  outcomes: Record<TaskOutcome, number> & { unresolved: number };
  /** accepted / (resolved outcomes), or null when no outcome is known yet. Matches
   *  the /admin/prompts acceptance metric (one definition, no drift). */
  acceptanceRate: number | null;
  meanCostMicro: number | null;
  /** Latency mean + p95 per model that actually answered (a fallback shows as its
   *  own row), so a slow fallback is visible against the primary. */
  latency: LatencyByModel[];
}

/** Per prompt-version run analytics for every task (R6), newest version first. */
export async function promptVersionStats(r: Range): Promise<PromptVersionStats[]> {
  const rangeR = rangeSql(r, sql`r.created_at`);
  // Per-version outcome distribution + mean cost.
  const versionRows = await db.execute<{
    prompt_id: string;
    task: string;
    version: number;
    primary_model: string;
    active: boolean;
    runs: number;
    accepted: number;
    regenerated: number;
    edited: number;
    rejected: number;
    unresolved: number;
    mean_cost: number | null;
  }>(sql`
    SELECT r.prompt_id, p.task, p.version, p.model AS primary_model, p.active,
           count(*)::int AS runs,
           count(*) FILTER (WHERE r.outcome = 'accepted')::int AS accepted,
           count(*) FILTER (WHERE r.outcome = 'regenerated')::int AS regenerated,
           count(*) FILTER (WHERE r.outcome = 'edited')::int AS edited,
           count(*) FILTER (WHERE r.outcome = 'rejected')::int AS rejected,
           count(*) FILTER (WHERE r.outcome IS NULL)::int AS unresolved,
           avg(r.cost_micro)::float8 AS mean_cost
      FROM llm_task_run r
      JOIN llm_prompt p ON p.id = r.prompt_id
     WHERE ${rangeR}
     GROUP BY r.prompt_id, p.task, p.version, p.model, p.active
     ORDER BY p.task ASC, p.version DESC
  `);

  // Latency mean + p95 per (version, model that actually answered). percentile_cont
  // is computed in Postgres — dependency-free, no rows shipped to JS.
  const latencyRows = await db.execute<{
    prompt_id: string;
    model: string;
    n: number;
    mean_ms: number | null;
    p95_ms: number | null;
  }>(sql`
    SELECT r.prompt_id, r.model,
           count(*)::int AS n,
           avg(r.duration_ms)::float8 AS mean_ms,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY r.duration_ms)::float8 AS p95_ms
      FROM llm_task_run r
     WHERE ${rangeR} AND r.duration_ms IS NOT NULL
     GROUP BY r.prompt_id, r.model
  `);

  const latByPrompt = new Map<string, LatencyByModel[]>();
  for (const l of latencyRows.rows) {
    const list = latByPrompt.get(l.prompt_id) ?? [];
    list.push({ model: l.model, runs: num(l.n), meanMs: num(l.mean_ms), p95Ms: num(l.p95_ms) });
    latByPrompt.set(l.prompt_id, list);
  }

  return versionRows.rows.map((v) => {
    const outcomes: Record<TaskOutcome, number> & { unresolved: number } = {
      accepted: num(v.accepted),
      regenerated: num(v.regenerated),
      edited: num(v.edited),
      rejected: num(v.rejected),
      unresolved: num(v.unresolved),
    };
    // Denominator = every KNOWN outcome, summed over TASK_OUTCOMES (not a re-typed
    // literal list) so it can't silently omit a future outcome.
    const resolved = TASK_OUTCOMES.reduce((s, o) => s + outcomes[o], 0);
    return {
      task: v.task,
      promptId: v.prompt_id,
      version: v.version,
      primaryModel: v.primary_model,
      active: v.active,
      runs: num(v.runs),
      outcomes,
      acceptanceRate: resolved > 0 ? num(v.accepted) / resolved : null,
      meanCostMicro: v.mean_cost,
      latency: (latByPrompt.get(v.prompt_id) ?? []).sort((a, b) => b.runs - a.runs),
    };
  });
}

export interface PromptFunnel {
  shown: number;
  clicked: number;
  generationShown: number;
  accepted: number;
  abandoned: number;
}

/** Feature-adoption funnel over the shared analytics_event sink (R22). */
export async function promptFunnel(r: Range): Promise<PromptFunnel> {
  const where = rangeSql(r, sql`ts`);
  // The funnel is a fixed 5-stage shape; each name maps to a distinct output field
  // below, so the query lists them inline. PROMPT_FUNNEL_EVENTS stays the source for
  // the client emitter + allowlist; a 6th stage is a deliberate multi-site edit here.
  const { rows } = await db.execute<{ name: string; n: number }>(sql`
    SELECT name, count(*)::int AS n
      FROM analytics_event
     WHERE ${where} AND name IN (
       'prompt_wand_shown','prompt_wand_clicked','prompt_generation_shown',
       'prompt_generation_accepted','prompt_generation_abandoned'
     )
     GROUP BY name
  `);
  const by = new Map(rows.map((x) => [x.name, num(x.n)]));
  return {
    shown: by.get("prompt_wand_shown") ?? 0,
    clicked: by.get("prompt_wand_clicked") ?? 0,
    generationShown: by.get("prompt_generation_shown") ?? 0,
    accepted: by.get("prompt_generation_accepted") ?? 0,
    abandoned: by.get("prompt_generation_abandoned") ?? 0,
  };
}
