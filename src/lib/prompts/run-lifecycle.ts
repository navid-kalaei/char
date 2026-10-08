// llm_task_run lifecycle: tiered retention (D10c) + per-user cascade-delete (R15b).
// Postgres is the AUTHORITATIVE store; the platform trace is a derived copy, cleared
// best-effort. Both operations live here so the run-row lifecycle has one home.

import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { getPromptPlatform, promptPlatformKind } from "@/lib/prompts/platform";
import { MS_PER_DAY } from "@/lib/now";
import { reportError } from "@/lib/report-error";
import { heldUserIdsSubquery } from "@/lib/community/legal-hold";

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
           -- L1: a held account's task bodies are evidence; keep them raw.
           AND user_id NOT IN (${heldUserIdsSubquery()})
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
 * How many drain ticks an erasure may fail before it stops being "retrying" and
 * becomes a reported incident. The retention loop is daily, so this is ~a month —
 * the point at which the age-based prune would have caught the traces anyway, i.e.
 * the moment silence would become indistinguishable from success.
 *
 * Crossing it does NOT stop the retries (an erasure obligation is never abandoned);
 * it starts reporting, once per tick.
 */
export const MAX_ERASURE_ATTEMPTS = 30;

/** Erasures attempted per drain tick — bounded work per sweep, like MAX_BATCHES_PER_RUN. */
const ERASURE_DRAIN_LIMIT = 50;

/**
 * Record an outstanding per-user trace-erasure obligation (sweep #11). Called BEFORE
 * the first delete attempt so a crash mid-erase still leaves the obligation recorded.
 * Idempotent — a second call for the same user keeps the original row (and its
 * attempt count).
 */
export async function markErasurePending(userId: string): Promise<void> {
  // Stamp the sink that holds the copy — only a drain on that same sink may later
  // certify the erasure (see promptPlatformKind).
  await db.execute(sql`
    INSERT INTO pending_trace_erasure (user_id, platform) VALUES (${userId}, ${promptPlatformKind()})
    ON CONFLICT (user_id) DO NOTHING
  `);
}

/** Clear a VERIFIED-complete erasure (see TraceDeleteResult). No-op if absent. */
export async function clearErasurePending(userId: string): Promise<void> {
  await db.execute(sql`DELETE FROM pending_trace_erasure WHERE user_id = ${userId}`);
}

export interface ErasureDrainResult {
  /** Erasures verified complete this tick (row removed). */
  cleared: number;
  /** Erasures still outstanding after this tick (row kept, will retry). */
  pending: number;
  /** Outstanding erasures past MAX_ERASURE_ATTEMPTS — reported, still retrying. */
  stuck: number;
  /** Obligations against a DIFFERENT sink than the one now configured — untouchable
   *  from here, so never attempted and never certified; reported instead. */
  orphaned: number;
}

/**
 * Re-drive outstanding trace erasures (sweep #11) — the missing retry for R15b.
 *
 * The account row is gone by the time an erasure fails, so nothing else can ever
 * re-drive it: without this, a delete that overran its wall-clock budget (or hit a
 * Langfuse outage) left the user's intimate traces queryable until the age-based
 * prune, up to RAW_BODY_RETENTION_DAYS later. That is a privacy obligation deferred
 * silently, so the design has no give-up branch:
 *
 *  - the attempt is counted BEFORE it runs (a crash can't spin at attempt 0);
 *  - a throw or an incomplete pass keeps the row — retried next tick;
 *  - only `complete && found === 0` (enumeration proved the copy empty, tolerating
 *    the platform's ~40s+ asynchronous deletion) clears it;
 *  - past MAX_ERASURE_ATTEMPTS it is REPORTED every tick and still retried;
 *  - an obligation against a DIFFERENT sink than the one now configured is never
 *    attempted and never certified (only the sink holding the copy can prove it
 *    gone) — it is reported as orphaned instead.
 *
 * Runs inside the retention sweep's advisory lock (instrumentation-node.ts), so a
 * fleet drains it once per tick. Never throws — the sweep's other work must survive
 * a platform outage.
 */
export async function drivePendingErasures(): Promise<ErasureDrainResult> {
  const kind = promptPlatformKind();
  const { rows } = await db.execute<{ user_id: string; attempts: number }>(sql`
    SELECT user_id, attempts FROM pending_trace_erasure
     WHERE platform = ${kind}
     ORDER BY last_attempt_at ASC NULLS FIRST
     LIMIT ${ERASURE_DRAIN_LIMIT}
  `);
  const platform = getPromptPlatform();
  const result: ErasureDrainResult = { cleared: 0, pending: 0, stuck: 0, orphaned: 0 };

  // Obligations recorded against a sink we are no longer pointed at. The configured
  // platform cannot see that copy — and FakePlatform would cheerfully report it empty
  // — so these are left strictly alone and surfaced instead. Reaching here means
  // CHAR_PROMPT_PLATFORM was changed with erasures still outstanding.
  const { rows: orphans } = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM pending_trace_erasure WHERE platform <> ${kind}
  `);
  result.orphaned = Number(orphans[0]?.n ?? 0);
  if (result.orphaned > 0) {
    reportError(
      "prompt.erasure.orphaned",
      new Error(
        `${result.orphaned} pending trace erasure(s) belong to a different platform than the configured '${kind}' — they CANNOT be discharged from here and the derived copy may still hold deleted users' content (R15b)`,
      ),
      { configuredPlatform: kind, orphaned: result.orphaned },
    );
  }

  for (const row of rows) {
    const userId = row.user_id;
    // Count the attempt FIRST: if the process dies mid-delete the attempt is still
    // on record, so a crash-looping erasure escalates instead of retrying forever
    // at attempt 0.
    const attempts = Number(row.attempts) + 1;
    await db.execute(sql`
      UPDATE pending_trace_erasure
         SET attempts = ${attempts}, last_attempt_at = now()
       WHERE user_id = ${userId}
    `);

    // A platform outage must not throw into the retention sweep — an un-erased row
    // is exactly what the next tick is for.
    const outcome = await platform.deleteTraces(userId).catch((err) => {
      console.error("[prompt-lifecycle] erasure re-drive failed for", userId, err);
      return { complete: false, found: -1 };
    });

    if (outcome.complete && outcome.found === 0) {
      await clearErasurePending(userId);
      result.cleared++;
      continue;
    }
    result.pending++;
    if (attempts >= MAX_ERASURE_ATTEMPTS) {
      result.stuck++;
      // Loud, once per tick (daily) — never a silent give-up. The row STAYS.
      reportError(
        "prompt.erasure.stuck",
        new Error(
          `per-user trace erasure has not completed after ${attempts} attempts — the derived copy may still hold this deleted user's content (R15b)`,
        ),
        { userId, attempts, found: outcome.found },
      );
    }
  }
  return result;
}

/**
 * Per-user cascade-delete (R15b) — remove ALL of a user's `llm_task_run` rows.
 * Postgres is authoritative: this DELETE is what counts and is awaited. The
 * platform trace copy is cleared best-effort (a failure there is logged, never
 * surfaced — the account is already gone). Called from the account-delete hook.
 *
 * The obligation to erase the derived copy is PERSISTED FIRST (sweep #11): the
 * pending row is written before anything is attempted, and removed only once a pass
 * verifies the copy is empty. Everything in between — a crash, an overrun budget, a
 * dead Langfuse — leaves the row for `drivePendingErasures` to finish.
 */
export async function deleteUserTaskRuns(userId: string): Promise<number> {
  // BEFORE the first attempt, so no crash window can lose the obligation. Its own
  // failure is reported, not thrown — the authoritative delete below must still run.
  await markErasurePending(userId).catch((err) => {
    reportError("prompt.erasure.mark-failed", err, { userId });
    console.error("[prompt-lifecycle] failed to record pending erasure for", userId, err);
  });

  const { rowCount } = await db.execute(sql`
    DELETE FROM llm_task_run WHERE user_id = ${userId}
  `);

  // Best-effort: clear the derived platform copy. Postgres delete already happened.
  // Typically this pass ENUMERATES the traces it deletes (found > 0), so the pending
  // row survives to the next tick, which verifies the copy is actually empty.
  const outcome = await getPromptPlatform()
    .deleteTraces(userId)
    .catch((err) => {
      console.error("[prompt-lifecycle] platform trace delete failed for", userId, err);
      return { complete: false, found: -1 };
    });
  if (outcome.complete && outcome.found === 0) await clearErasurePending(userId).catch(() => {});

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
