// llm_task_run lifecycle: tiered retention (D10c) + per-user cascade-delete (R15b).
// Postgres is the AUTHORITATIVE store; the platform trace is a derived copy, cleared
// best-effort. Both operations live here so the run-row lifecycle has one home.

import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { getPromptPlatform } from "@/lib/prompts/platform";
import { MS_PER_DAY } from "@/lib/now";

/**
 * Raw-body retention window, in days (D10c). Aggregate per-version stats
 * (outcome, cost, duration, model, prompt_id) are kept FOREVER — only the raw
 * user-authored bodies (input / output / final_text) are scrubbed past this
 * window. The number is a privacy policy on intimate content (owner-set, V3),
 * single-sourced here; the drift-guard test (prompt-lifecycle-tests.ts) exercises
 * the boundary so a hardcoded number in the query can't silently diverge.
 */
export const RAW_BODY_RETENTION_DAYS = 30;

/** Default scrub batch size — bounded so the prune is partition-friendly (never a
 *  single big UPDATE on the hot table) and each statement touches a predictable
 *  slice via the `created_at` index. */
export const RETENTION_BATCH_SIZE = 1000;

/** Safety cap on batches per run so a pathological backlog can't spin forever in
 *  one tick — the remainder is picked up next tick. */
const MAX_BATCHES_PER_RUN = 10_000;

/**
 * The retention cutoff as an ISO timestamp: rows/traces OLDER than this are past the
 * window. The ONE place the window math lives — both the Postgres raw-body scrub and
 * the derived-copy (Langfuse) prune derive their cutoff here, so the two can never
 * diverge onto different windows (single-source constant rule; the boundary drift-guard
 * in prompt-lifecycle-tests.ts / langfuse-retention-tests.ts pins it to the constant).
 */
export function retentionCutoffIso(retentionDays = RAW_BODY_RETENTION_DAYS): string {
  return new Date(Date.now() - Math.max(0, retentionDays) * MS_PER_DAY).toISOString();
}

export interface PruneResult {
  scrubbed: number;
  batches: boolean; // true if it ran more than one batch (partition-friendly proof)
}

/**
 * Scrub raw bodies from `llm_task_run` rows older than the retention window, in
 * bounded batches. The row itself survives (aggregate stats are forever, D10c);
 * only `input`/`output`/`final_text` are cleared. `input` is NOT NULL, so it is
 * set to '' (a scrubbed marker) rather than NULL.
 *
 * Batching: each pass updates at most `batchSize` of the oldest still-un-scrubbed
 * rows and loops until a pass scrubs nothing. Idempotent — a row already scrubbed
 * no longer matches the predicate, so re-running is a no-op.
 */
export async function pruneRawTaskBodies(opts?: {
  batchSize?: number;
  retentionDays?: number;
}): Promise<PruneResult> {
  const batchSize = Math.max(1, opts?.batchSize ?? RETENTION_BATCH_SIZE);
  const retentionDays = Math.max(0, opts?.retentionDays ?? RAW_BODY_RETENTION_DAYS);
  const cutoff = retentionCutoffIso(retentionDays);

  let scrubbed = 0;
  let passes = 0;
  for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
    // A row is "still raw" iff any body column still holds content — so an
    // already-scrubbed old row never re-matches (idempotent, terminates).
    const { rowCount } = await db.execute(sql`
      WITH batch AS (
        SELECT id FROM llm_task_run
         WHERE created_at < ${cutoff}
           AND (input <> '' OR output IS NOT NULL OR final_text IS NOT NULL)
         ORDER BY created_at
         LIMIT ${batchSize}
      )
      UPDATE llm_task_run r
         SET input = '', output = NULL, final_text = NULL
        FROM batch
       WHERE r.id = batch.id
    `);
    const n = rowCount ?? 0;
    if (n === 0) break;
    scrubbed += n;
    passes++;
  }
  return { scrubbed, batches: passes > 1 };
}

/**
 * Per-user cascade-delete (R15b) — remove ALL of a user's `llm_task_run` rows.
 * Postgres is authoritative: this DELETE is what counts and is awaited. The
 * platform trace copy is cleared best-effort (a failure there is logged, never
 * surfaced — the account is already gone). Called from the account-delete hook.
 */
export async function deleteUserTaskRuns(userId: string): Promise<number> {
  const { rowCount } = await db.execute(sql`
    DELETE FROM llm_task_run WHERE user_id = ${userId}
  `);
  // Best-effort: clear the derived platform copy. Postgres delete already happened.
  await getPromptPlatform()
    .deleteTraces(userId)
    .catch((err) => console.error("[prompt-lifecycle] platform trace delete failed for", userId, err));
  return rowCount ?? 0;
}

/**
 * Retention-prune the DERIVED platform trace copy (R15c) on the SAME window as the
 * Postgres raw-body scrub. Called from the daily retention sweep. Best-effort: Langfuse
 * is a derived copy, so the platform reports its own failures and never throws here;
 * FakePlatform just filters its in-process ring. Langfuse OSS has no TTL (Enterprise-
 * gated), so WE drive retention from this loop via the delete API.
 */
export async function prunePlatformTraces(opts?: { retentionDays?: number }): Promise<void> {
  const retentionDays = Math.max(0, opts?.retentionDays ?? RAW_BODY_RETENTION_DAYS);
  await getPromptPlatform().pruneTracesOlderThan(retentionCutoffIso(retentionDays));
}
