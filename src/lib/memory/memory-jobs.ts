// The memory-backfill work queue. See the chat_memory_job table comment for WHY a
// queue exists at all (short version: importing a 1000-message history means
// embedding every message and, if the user opts in, dozens of metered extractor
// calls — that cannot run inline in an HTTP request without spiking the server and
// losing everything on a crash).
//
// Design notes that matter:
//
//  * BOUNDED SLICES, not one long run. Each lease does a small, capped amount of work
//    and then re-queues itself. That's the buffering: a 20k-message import drains as
//    a long tail of cheap ticks instead of one process-hogging burst.
//  * THE POINTERS ARE THE CURSOR. Progress lives in the chat row
//    (vector_indexed_through / extracted_through), not in the job. A job that dies
//    mid-slice simply resumes where the pointer got to, so retries are free and can
//    never double-work or double-bill (commitExtraction CASes the pointer, and the
//    wallet dedups on (source, ref_id)).
//  * FAIL SOFT, SURFACE LOUD. A failure backs off and retries; after MAX_ATTEMPTS it
//    parks as "failed" with a sanitized reason the Memory drawer can show. It never
//    silently disappears.

import { randomUUID } from "crypto";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import type { JobReason } from "@/lib/analytics/job-events";
import { and, eq, sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db, chatMemoryJob } from "@/db/index";
import { isChatPrivateById } from "@/lib/memory/private-guard";
import { assertNever } from "@/lib/utils";

/** The closed set of backfill work. A new kind must be handled in runMemoryJob. */
export type MemoryJobKind = "vector_backfill" | "memory_backfill";
export type MemoryJobStatus = "queued" | "running" | "done" | "failed";

export interface MemoryJob {
  id: string;
  userId: string;
  chatId: string;
  kind: MemoryJobKind;
  status: MemoryJobStatus;
  attempts: number;
  lastError: string | null;
  /** Epoch ms the job was first enqueued — whole-backfill wall time derives from it. */
  createdAt: number;
}

/** Give up after this many failed attempts and park the job as `failed`. */
export const MAX_ATTEMPTS = 5;

/** Backoff: 30s, 1m, 2m, 4m … capped. Named, not a magic literal. */
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_CAP_MS = 15 * 60_000;

export function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_CAP_MS);
}

/**
 * Queue a backfill for a chat. Idempotent: the partial unique index
 * (chat_id, kind) WHERE status IN ('queued','running') means a second enqueue while
 * one is already live is a no-op — double-clicking "Build memory" cannot queue the
 * work twice.
 */
export async function enqueueMemoryJob(
  userId: string,
  chatId: string,
  kind: MemoryJobKind
): Promise<void> {
  // A private chat never gets a memory job (private-encrypted-chats.md §5.3).
  if (await isChatPrivateById(userId, chatId)) return;
  const now = Date.now();
  const rows = await db
    .insert(chatMemoryJob)
    .values({
      id: randomUUID(),
      userId,
      chatId,
      kind,
      status: "queued",
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: chatMemoryJob.id });
  // Lifecycle: only a REAL insert is an enqueue — the idempotent no-op isn't.
  // (No job_started for memory jobs: they run as many requeued slices, so the
  // enqueue→terminal pair is the honest lifecycle.)
  const inserted = rows[0];
  if (inserted) {
    emitJobEvent(userId, "job_enqueued", {
      kind: "memory_job",
      job_id: inserted.id,
      chat_id: chatId,
      task: kind,
    });
  }
}

/**
 * Atomically claim the oldest due job. `FOR UPDATE SKIP LOCKED` is what lets several
 * replicas drain the queue at once without any of them colliding or blocking — each
 * one skips rows another has already locked.
 */
export async function leaseNextJob(): Promise<MemoryJob | null> {
  const now = Date.now();
  const rows = await db.execute<{
    id: string;
    user_id: string;
    chat_id: string;
    kind: string;
    status: string;
    attempts: number;
    last_error: string | null;
    created_at: number;
  }>(sql`
    UPDATE chat_memory_job
       SET status = 'running', updated_at = ${now}
     WHERE id = (
       SELECT id FROM chat_memory_job
        WHERE status = 'queued' AND next_attempt_at <= ${now}
        ORDER BY next_attempt_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
    RETURNING id, user_id, chat_id, kind, status, attempts, last_error, created_at
  `);
  const row = rows.rows[0];
  if (!row) return null;
  // The DB column is plain text; narrow it at this boundary rather than trusting it.
  const kind = row.kind === "memory_backfill" ? "memory_backfill" : "vector_backfill";
  return {
    id: row.id,
    userId: row.user_id,
    chatId: row.chat_id,
    kind,
    status: "running",
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: Number(row.created_at),
  };
}

/**
 * How many jobs of this kind have EVER been enqueued for the chat (any status).
 * This is the extraction BILLING EPOCH: each confirmed "Build memory" click
 * creates one job row, and the extractor folds the count into its debit refIds
 * (`<chatId>:b<epoch>:<to>`), so a rebuild the user explicitly confirmed (and
 * was quoted for) bills anew instead of no-op'ing against the previous run's
 * idempotent (source, ref_id) rows — that was a real under-billing hole: N
 * rebuild clicks cost the platform N provider runs and billed the user once.
 * Retries WITHIN one run share the job row, so the epoch — and the idempotency
 * guarantee — is unchanged where it matters.
 */
export async function countMemoryJobs(
  userId: string,
  chatId: string,
  kind: MemoryJobKind
): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(chatMemoryJob)
    .where(
      and(eq(chatMemoryJob.userId, userId), eq(chatMemoryJob.chatId, chatId), eq(chatMemoryJob.kind, kind))
    );
  return rows[0]?.n ?? 0;
}

/**
 * Is a backfill of this kind currently live (queued or running) for the chat?
 * Same predicate as the partial unique index, so it's an index hit. The chat
 * route uses it to PAUSE the per-turn auto-extraction while a backfill drains —
 * the job re-reads the chat each lease and extracts new messages itself, so a
 * concurrent auto pass would only race the CAS and waste a model call.
 */
export async function hasLiveMemoryJob(
  userId: string,
  chatId: string,
  kind: MemoryJobKind
): Promise<boolean> {
  const rows = await db
    .select({ id: chatMemoryJob.id })
    .from(chatMemoryJob)
    .where(
      and(
        eq(chatMemoryJob.userId, userId),
        eq(chatMemoryJob.chatId, chatId),
        eq(chatMemoryJob.kind, kind),
        sql`${chatMemoryJob.status} IN ('queued', 'running')`
      )
    )
    .limit(1);
  return rows.length > 0;
}

/** The slice finished and there is more to do — put it back at the front. */
export async function requeueJob(jobId: string): Promise<void> {
  const now = Date.now();
  await db
    .update(chatMemoryJob)
    .set({ status: "queued", nextAttemptAt: now, updatedAt: now, lastError: null })
    .where(eq(chatMemoryJob.id, jobId));
}

/** The pointer reached the end — the job is done. */
export async function completeJob(jobId: string): Promise<void> {
  const now = Date.now();
  await db
    .update(chatMemoryJob)
    .set({ status: "done", updatedAt: now, lastError: null })
    .where(eq(chatMemoryJob.id, jobId));
}

/**
 * The slice threw. Back off and retry, or park it as failed once we've tried enough.
 * `reason` must already be sanitized — it is shown to the user.
 */
export async function failJob(
  job: MemoryJob,
  reason: string,
  terminal = false,
  failureReason?: JobReason,
): Promise<void> {
  const now = Date.now();
  const attempts = job.attempts + 1;
  const giveUp = terminal || attempts >= MAX_ATTEMPTS;
  await db
    .update(chatMemoryJob)
    .set({
      status: giveUp ? "failed" : "queued",
      attempts,
      nextAttemptAt: giveUp ? now : now + backoffMs(attempts),
      lastError: reason.slice(0, 500),
      updatedAt: now,
    })
    .where(eq(chatMemoryJob.id, job.id));
  // Lifecycle: only the terminal park is a job_failed — a backoff retry is
  // queue-internal. Attempts exhausted without a classified cause = stalled.
  if (giveUp) {
    emitJobEvent(job.userId, "job_failed", {
      kind: "memory_job",
      job_id: job.id,
      chat_id: job.chatId,
      task: job.kind,
      attempts,
      reason: failureReason ?? (terminal ? "provider_error" : "stalled"),
      duration_ms: now - job.createdAt,
    });
  }
}

export interface MemoryJobView {
  kind: MemoryJobKind;
  status: MemoryJobStatus;
  lastError: string | null;
}

/**
 * The live/most-recent job for a chat, for the Memory drawer. Scoped by userId — a
 * chat's job is only visible to its owner. ORDERED oldest→newest: with rebuilds a
 * chat accumulates several backfill rows, and the panel must judge state by the
 * LATEST one — an unordered list is how a long-since-recovered chat kept showing
 * its old "Memory build stopped" card.
 */
export async function readJobsForChat(userId: string, chatId: string): Promise<MemoryJobView[]> {
  const rows = await db
    .select({
      kind: chatMemoryJob.kind,
      status: chatMemoryJob.status,
      lastError: chatMemoryJob.lastError,
    })
    .from(chatMemoryJob)
    .where(and(eq(chatMemoryJob.userId, userId), eq(chatMemoryJob.chatId, chatId)))
    .orderBy(chatMemoryJob.createdAt);
  return rows.map((r) => ({
    kind: r.kind === "memory_backfill" ? "memory_backfill" : "vector_backfill",
    status: toStatus(r.status),
    lastError: r.lastError,
  }));
}

function toStatus(raw: string): MemoryJobStatus {
  switch (raw) {
    case "queued":
    case "running":
    case "done":
    case "failed":
      return raw;
    default:
      return "failed";
  }
}

/** Describe a job kind for a human. Exhaustive — a new kind is a compile error. */
export function describeJobKind(kind: MemoryJobKind): string {
  switch (kind) {
    case "vector_backfill":
      return "Indexing imported history";
    case "memory_backfill":
      return "Building memory from history";
    default:
      return assertNever(kind);
  }
}
