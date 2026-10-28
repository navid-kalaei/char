// Runpod serverless (worker-comfyui) wire protocol — run → poll status → decode.
// docs/roadmap/engineering/runpod-image-generation.md §3.2.
//
// This file is ONE provider's protocol and nothing else — the wall clock, the
// CHAR_FAKE_IMAGE seam, the img2img strength and the "which provider" decision
// live in `providers/dispatch.ts` + `providers/contract.ts`, reached only through
// the render seam (`render.ts`, scripts/spend-guard-tests.mjs). The graph itself
// comes from the pure builder in comfy-workflow.ts, driven by the catalog row's
// loader recipe.
//
// Durable job ids: the worker's job id outlives our request. When the seam
// hands in `hooks`, the id is reported the moment /run returns and a missed
// deadline surfaces as RenderPendingError (the reclaim sweeper finishes the
// job later) instead of a cancel + timeout. Without hooks the job is cancelled
// at the deadline so we stop paying for output nobody can bill.
//
// The API key comes from the image catalog's encrypted credentials (NEVER
// scripts/.env). Errors carry a sliced upstream body for logUpstreamError and
// are always classified before anything reaches a client.

import { randomInt } from "crypto";
import { z } from "zod";
import { buildComfyWorkflow, comfyModelOf } from "@/lib/images/comfy-workflow";
import type { RunpodBackend } from "@/lib/images/image-catalog";
import {
  BODY_SLICE,
  RenderHttpError,
  SEED_MAX,
  left,
  type ImageRenderRequest,
  type OnRenderMeta,
  type RenderMeta,
} from "@/lib/images/providers/contract";

const RUNPOD_BASE = "https://api.runpod.ai/v2";
const POLL_INTERVAL_MS = 2_000;
/** The name the img2img reference is uploaded under in the worker's input dir —
 *  what the graph's LoadImage node reads. */
/** The reference image's file name inside the worker's ComfyUI input dir.
 *  ComfyUI's LoadImage decodes by content (PIL), but the extension still has to
 *  be truthful for the worker's upload allowlist — a stored master is WebP. */
function refImageName(mime: string): string {
  return `ref.${mime === "image/webp" ? "webp" : mime === "image/jpeg" ? "jpg" : "png"}`;
}
// ComfyUI has no "provider-random" seed; -1 on the request becomes one here —
// drawn against the SHARED `SEED_MAX` (contract.ts), never this arm's own
// int32 ceiling, so a seed minted on a Runpod render stays replayable on every
// other provider in the roster.
/** A job's own execution cap can never be shorter than this — a cold worker
 *  needs a few seconds before the first sample. */
const MIN_EXECUTION_TIMEOUT_MS = 5_000;

const runSchema = z.object({ id: z.string().min(1) });
const statusSchema = z.object({
  status: z.string(),
  output: z
    .object({ images: z.array(z.object({ data: z.string() })).optional() })
    .optional(),
  error: z.unknown().optional(),
  // Runpod's own clock — reported on terminal states, absent while queued.
  delayTime: z.number().optional(),
  executionTime: z.number().optional(),
  workerId: z.string().optional(),
});

/** The provider-side timing a status read carries; null when Runpod omitted it. */
export type RunpodTiming = Pick<RenderMeta, "providerMs" | "queueMs" | "workerId">;

/** The deadline passed while the job is still queued/running; the seam owns
 *  the job id from here on. */
export class RenderPendingError extends Error {
  readonly taskId: string;
  constructor(taskId: string) {
    super(`Runpod job still running at the deadline (task ${taskId})`);
    this.name = "RenderPendingError";
    this.taskId = taskId;
  }
}

export interface RenderTaskHooks {
  /** Called once, right after the provider has a durable job id. */
  onSubmitted: (taskId: string) => Promise<void> | void;
  /**
   * How long the job may live ON THE PROVIDER, in ms — the whole point of a
   * durable job being that it outlives our request. It must cover the window
   * the reclaim sweeper is still willing to collect it in
   * (`RENDER_TASK_RETENTION_MS`); a request-length cap kills the job at the very
   * moment we stop waiting, so every reclaim then read back
   * `Runpod job FAILED: executionTimeout exceeded` and the image was lost.
   */
  jobBudgetMs: number;
}

export type RunpodPollResult =
  | { state: "pending" }
  | { state: "completed"; bytes: Uint8Array; timing: RunpodTiming }
  | { state: "failed"; reason: string; timing: RunpodTiming };

/** `JSON.parse` + `safeParse` behind one throw, in the "Runpod …" vocabulary. */
function parseBody<T>(schema: z.ZodType<T>, text: string, what: string): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Runpod ${what}: response was not JSON: ${text.slice(0, BODY_SLICE)}`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Runpod ${what}: unexpected response shape: ${text.slice(0, BODY_SLICE)}`);
  }
  return parsed.data;
}

const authHeaders = (apiKey: string) => ({ authorization: `Bearer ${apiKey}` });

function decodeImage(data: string): Uint8Array {
  // The worker returns raw base64; tolerate a data-URI prefix all the same.
  const comma = data.indexOf(",");
  return new Uint8Array(Buffer.from(comma >= 0 && data.startsWith("data:") ? data.slice(comma + 1) : data, "base64"));
}

function timingOf(s: z.infer<typeof statusSchema>): RunpodTiming {
  return { providerMs: s.executionTime ?? null, queueMs: s.delayTime ?? null, workerId: s.workerId ?? null };
}

function statusDetail(s: z.infer<typeof statusSchema>): string {
  if (typeof s.error === "string") return s.error.slice(0, BODY_SLICE);
  if (s.error !== undefined) return JSON.stringify(s.error).slice(0, BODY_SLICE);
  return "(no detail)";
}

/** One status read, classified. Shared by the in-request poll loop and the
 *  reclaim sweeper. */
export async function runpodPoll(
  apiKey: string,
  backend: RunpodBackend,
  taskId: string,
  signal?: AbortSignal,
): Promise<RunpodPollResult> {
  const res = await fetch(`${RUNPOD_BASE}/${backend.endpointId}/status/${encodeURIComponent(taskId)}`, {
    headers: authHeaders(apiKey),
    ...(signal ? { signal } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new RenderHttpError("Runpod status", res.status, text, res.headers);
  const s = parseBody(statusSchema, text, "status");
  switch (s.status) {
    case "COMPLETED": {
      const data = s.output?.images?.[0]?.data;
      if (!data) throw new Error("Runpod job COMPLETED but returned no image");
      return { state: "completed", bytes: decodeImage(data), timing: timingOf(s) };
    }
    case "FAILED":
    case "CANCELLED":
    case "TIMED_OUT":
      return { state: "failed", reason: `Runpod job ${s.status}: ${statusDetail(s)}`, timing: timingOf(s) };
    default:
      return { state: "pending" };
  }
}

/** Best-effort cancel — the caller has already decided the job is not wanted;
 *  a failed cancel is a cost leak to log, not a failure to surface. */
export async function runpodCancel(apiKey: string, backend: RunpodBackend, taskId: string): Promise<void> {
  const res = await fetch(`${RUNPOD_BASE}/${backend.endpointId}/cancel/${encodeURIComponent(taskId)}`, {
    method: "POST",
    headers: authHeaders(apiKey),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new RenderHttpError("Runpod cancel", res.status, await res.text(), res.headers);
}

export async function runpodRender(
  apiKey: string,
  backend: RunpodBackend,
  r: ImageRenderRequest,
  deadline: number,
  hooks?: RenderTaskHooks,
  onMeta?: OnRenderMeta,
): Promise<Uint8Array> {
  const workflow = buildComfyWorkflow({
    model: comfyModelOf(backend, r),
    prompt: r.prompt,
    negative: r.negative,
    seed: r.seed === -1 ? randomInt(0, SEED_MAX) : r.seed,
    width: r.width,
    height: r.height,
    ...(r.init ? { init: { imageName: refImageName(r.init.mime), denoise: r.init.strength } } : {}),
    filenamePrefix: "char",
  });
  const runRes = await fetch(`${RUNPOD_BASE}/${backend.endpointId}/run`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders(apiKey) },
    body: JSON.stringify({
      input: {
        workflow,
        ...(r.init ? { images: [{ name: refImageName(r.init.mime), image: r.init.imageBase64 }] } : {}),
      },
      // The job's own cap: a crashed replica's orphan still dies on time. A
      // DURABLE job is capped by how long the sweeper will keep collecting it,
      // not by how long this request waits — see `RenderTaskHooks.jobBudgetMs`.
      policy: {
        executionTimeout: Math.max(
          MIN_EXECUTION_TIMEOUT_MS,
          hooks ? hooks.jobBudgetMs : deadline - Date.now(),
        ),
      },
    }),
    signal: left(deadline),
  });
  const runText = await runRes.text();
  if (!runRes.ok) throw new RenderHttpError("Runpod run", runRes.status, runText, runRes.headers);
  const { id: taskId } = parseBody(runSchema, runText, "run");
  try {
    await hooks?.onSubmitted(taskId);
  } catch (err) {
    // The job exists but nobody owns it (the task-row insert failed) — the
    // sweeper will never collect it, so stop paying for it (audit S9).
    runpodCancel(apiKey, backend, taskId).catch(() => {});
    throw err;
  }

  // What crossing the deadline MEANS — one verdict, thrown from whichever await
  // happens to notice we crossed it. It used to be reachable only from the top
  // of the loop, and the loop sleeps 2 s between reads: a deadline landing
  // inside that sleep made the next status read carry `left(deadline)` = 1 ms,
  // so it aborted instantly and the AbortError escaped as a plain provider
  // timeout — skipping BOTH branches below. Measured on a 4-image batch: one
  // image per batch outlived the 90 s clock and came back 502 (hold released,
  // image lost) instead of the durable 202 its caller asked for, with the
  // Runpod job left running and uncancelled.
  const deadlineExit = (): Error => {
    if (hooks) return new RenderPendingError(taskId);
    // Nobody can bill a late result — stop paying for it.
    runpodCancel(apiKey, backend, taskId).catch(() => {});
    return new Error("Runpod generation timed out");
  };

  for (;;) {
    if (Date.now() > deadline) throw deadlineExit();
    await new Promise((res) => setTimeout(res, POLL_INTERVAL_MS));
    // The sleep, then the read itself: both can be where the clock runs out.
    if (Date.now() > deadline) throw deadlineExit();
    let poll: RunpodPollResult;
    try {
      poll = await runpodPoll(apiKey, backend, taskId, left(deadline));
    } catch (err) {
      // Past the line by the time the read failed — the job may well still be
      // alive, so hand it on (or cancel it) rather than calling it a failure.
      if (Date.now() > deadline) throw deadlineExit();
      throw err;
    }
    if (poll.state === "pending") continue;
    onMeta?.({ provider: "runpod", httpStatus: 200, rateLimit: null, safety: null, ...poll.timing });
    if (poll.state === "completed") return poll.bytes;
    throw new Error(poll.reason);
  }
}
