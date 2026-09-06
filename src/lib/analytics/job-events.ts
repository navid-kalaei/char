// Job-lifecycle event contract — the ONE source (fragility rules 3/5/11) for the
// event names, job kinds, reason enums, and props schema shared by the server
// emitter (job-lifecycle.ts), the Postgres allowlist/schemas (analytics-events.ts),
// and the client cancel/activity emitters. Pure constants + zod only (no db/server
// imports) so the client bundle can import it safely — the prompt-funnel-events.ts
// pattern.

import { z } from "zod";
import { assertNever } from "@/lib/utils";
import type { TaskFailureCode } from "@/lib/prompts/tasks";

/** The five lifecycle phases every long-running flow reports. */
export const JOB_LIFECYCLE_EVENTS = [
  "job_enqueued",
  "job_started",
  "job_succeeded",
  "job_failed",
  "job_canceled",
] as const;
export type JobLifecycleEvent = (typeof JOB_LIFECYCLE_EVENTS)[number];

/** Every instrumented long-running flow. Adding a kind here is the whole edit —
 *  the props schema and emitters derive from it. */
export const JOB_KINDS = [
  "task", // runTask — studio turn derives, creator build sections, rerolls, deals, wand
  "studio_turn", // the studio zero-balance queue (the turn row IS the queue)
  "creator_build", // whole cast-member build (enqueue → sections → ready)
  "portrait_batch", // creator portrait batch sub-queue
  "creator_deal", // creator suggestion deal queue
  "memory_job", // chat_memory_job rows (vector/memory backfill)
  "chat_reply", // one streamed chat reply (request-scoped, but outlives the page)
  "image", // one generateImage call (PostHog-only; PG truth is image_generated/_failed)
  "chat_import", // client-side import flow (no server job row; cancel/activity only)
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/** Closed reason set for job_failed / job_canceled. Coarse on purpose — the raw
 *  provider/task code rides alongside in `code` for drill-down. */
export const JOB_REASONS = [
  "user_canceled", // an explicit user action removed the job (session delete, cancel button)
  "client_disconnected", // the page went away mid-stream; the server finished or dropped it
  "zero_balance", // wallet empty (insufficient_balance / quota-class terminal park)
  "provider_error", // upstream model/provider failure of any class
  "screen_blocked", // safety screen refused the output
  "timeout", // wall-clock expiry, incl. queue staleness reapers
  "rate_limited", // our own rate brake refused to start it
  "stalled", // attempts exhausted without a terminal outcome
  "interrupted", // process died mid-run (orphaned `running` demoted)
  "invalid_output", // model answered but the output failed the task contract
] as const;
export type JobReason = (typeof JOB_REASONS)[number];

/** Shared wire shape for all five job_* events (PG + PostHog). Metadata ONLY —
 *  ids, enums, durations; never message/prompt/persona text or image data. */
export const jobEventProps = z.looseObject({
  kind: z.enum(JOB_KINDS),
  job_id: z.string().optional(),
  reason: z.enum(JOB_REASONS).optional(),
  /** Raw failure/task code for drill-down (e.g. a TaskFailureCode). */
  code: z.string().optional(),
  task: z.string().optional(),
  model: z.string().optional(),
  attempts: z.number().optional(),
  duration_ms: z.number().optional(),
  chat_id: z.string().optional(),
  character_id: z.string().optional(),
  session_id: z.string().optional(),
});
export type JobEventProps = z.infer<typeof jobEventProps>;

/** Collapse the task-spine failure codes into the closed reason set. Exhaustive:
 *  a new TaskFailureCode is a compile error here, not a silent "provider_error". */
export function taskFailureToReason(code: TaskFailureCode): JobReason {
  switch (code) {
    case "timeout":
      return "timeout";
    case "rate_limit":
      return "rate_limited";
    case "empty_output":
    case "invalid_output":
      return "invalid_output";
    case "quota":
      return "zero_balance";
    case "auth":
    case "no_key":
    case "model":
    case "no_model":
    case "context_overflow":
    case "bad_request":
    case "provider_down":
    case "routing_unavailable":
    case "backend_unreachable":
    case "unknown":
      return "provider_error";
    default:
      return assertNever(code);
  }
}
