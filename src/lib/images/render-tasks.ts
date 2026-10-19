// Durable render tasks — the §6.2 reclaim design (novita-outage-2026-08-28.md):
// a provider job id persisted the moment it exists, a `pending` handoff when the
// request's deadline passes, and a sweeper that finishes the job through the
// SAME delivery tail (deliver.ts) the in-request path uses.
//
// Money rules the sweeper relies on (verified in wallet.ts + billing-wallet-tests):
// settleTurn debits AND releaseReserve frees a `held` OR `expired` reserve (only
// released/settled are skipped), and the reconciler abandons an unsettled reserve
// after DEFAULT_ABANDON_MIN (60 min). So a late delivery inside that window bills
// normally and a late failure frees the hold at once.
//
// Idempotency (audit S3): the record step writes the task's `image_id` in the
// same transaction as the generated_image row. A row re-leased with `image_id`
// already set (a lost close, a crash mid-attach, a second replica) is FINISHED —
// origin attach + terminal status — never re-polled and re-delivered.
//
// Runs on its OWN fast tick (`startImageTaskLoop`), not the 5-minute reconcile
// one it used to share: an open row is a live skeleton tile someone is watching,
// and five minutes of that reads as a broken image rather than a late one. No
// fleet advisory lock is needed because rows lease themselves with FOR UPDATE
// SKIP LOCKED (the studio-queue shape) — instances never collide on a row, and
// a slow poll never blocks the tick.

import { randomUUID } from "crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/index";
import {
  generatedImage,
  imageRenderTask,
  type ImageRenderTaskOrigin,
  type ImageRenderTaskStatus,
} from "@/db/schema/images";
import { releaseReserve } from "@/lib/billing/wallet";
import { numEnv } from "@/lib/env-flags";
import { deliverRenderedImage, recordRenderFailure, type DeliveryContext, type RenderStage } from "@/lib/images/deliver";
import { imageCredentialKey, loadImageCatalog, type ImageModel } from "@/lib/images/image-catalog";
import { cancelRenderTask, pollRenderTask } from "@/lib/images/render";
import { generatedImageParamsSchema, type GeneratedImageParams } from "@/lib/images/store";
import { imageTierUrls } from "@/lib/images/urls";
import { nowMs } from "@/lib/now";
import { newPublicId } from "@/lib/short-id";
import { attachDeliveredStudioImage } from "@/lib/studio/turns";
import {
  attachDeliveredBatchImage,
  attachDeliveredBuildPortrait,
  failBatchRender,
  failBuildPortrait,
} from "@/lib/characters/creator-build";
import { postDiscordBilling, reportError } from "@/lib/report-error";

/** How long a task may stay open before the sweeper cancels it and releases
 *  the hold. Runpod keeps async results 30 min after completion; the reserve
 *  is abandoned at 60 min — this must sit inside both. */
const TASK_RETENTION_MS = numEnv(process.env.CHAR_IMAGE_TASK_RETENTION_MS, 25 * 60_000);
/** The same window, read by the generation flow: it is ALSO the cap a durable
 *  job carries on the provider (`RenderTaskHooks.jobBudgetMs`). One number, or
 *  the sweeper spends 25 minutes collecting a job the provider already killed —
 *  which is exactly what a request-length cap produced. */
export const RENDER_TASK_RETENTION_MS = TASK_RETENTION_MS;
/** A `running` row whose request should long have finished (crashed replica,
 *  killed process) is adopted by the sweeper after the request budget + grace. */
const RUNNING_ADOPT_MS = numEnv(process.env.CHAR_IMAGE_TASK_ADOPT_MS, 4 * 60_000);
/** How long a sweeper OWNS a row it leased: must outlast the whole delivery
 *  tail (screen 60–90 s + R2 + sharp) or a second replica re-leases mid-tail
 *  and delivers twice (audit S4). Poll cadence is a separate number below. */
const LEASE_MS = 3 * 60_000;
/** How soon a still-pending job is read again. Was the lease (60 s), which
 *  made a job that finished at t=95 s land at t≈150 s (audit S1). */
const POLL_INTERVAL_MS = 5_000;
/** Rows one tick will touch. Cheap polls; the delivery tail dominates. */
const SWEEP_BATCH = 20;

export interface RenderTaskContext {
  userId: string;
  modelId: string;
  reserveId: string | null;
  characterLineageId: string | null;
  personaId: string | null;
  origin: ImageRenderTaskOrigin;
  originRef: string | null;
  sessionId: string | undefined;
  flowId: string;
  flowName: string | undefined;
  prompt: string;
  userPrompt: string | null;
  negative: string | null;
  params: GeneratedImageParams;
  startedAt: number;
  /** generated_image.chat_id / anchor_index, carried to a late delivery. */
  chatId: string | null;
  anchorIndex: number | null;
}

/** Written by the render seam's `onSubmitted` hook — the job id is durable
 *  from this line on. Returns the row's internal id. */
export async function insertRenderTask(
  ctx: RenderTaskContext,
  job: { provider: string; endpointId: string; taskId: string },
): Promise<{ id: string; shortId: string }> {
  const id = randomUUID();
  const shortId = newPublicId();
  const now = nowMs();
  await db.insert(imageRenderTask).values({
    id,
    shortId,
    provider: job.provider,
    taskId: job.taskId,
    endpointId: job.endpointId,
    userId: ctx.userId,
    modelId: ctx.modelId,
    reserveId: ctx.reserveId,
    characterLineageId: ctx.characterLineageId,
    personaId: ctx.personaId,
    origin: ctx.origin,
    originRef: ctx.originRef,
    sessionId: ctx.sessionId ?? null,
    flowId: ctx.flowId,
    flowName: ctx.flowName ?? null,
    prompt: ctx.prompt,
    userPrompt: ctx.userPrompt,
    negative: ctx.negative,
    params: ctx.params,
    chatId: ctx.chatId,
    anchorIndex: ctx.anchorIndex,
    status: "running" satisfies ImageRenderTaskStatus,
    attempts: 0,
    // Adopted only if the request dies without a verdict (see RUNNING_ADOPT_MS).
    nextPollAt: ctx.startedAt + RUNNING_ADOPT_MS,
    imageId: null,
    error: null,
    submittedAt: now,
    updatedAt: now,
  });
  return { id, shortId };
}

/** The request hit its deadline: hand the job to the sweeper. */
export async function markRenderTaskPending(id: string): Promise<void> {
  const now = nowMs();
  await db
    .update(imageRenderTask)
    .set({ status: "pending" satisfies ImageRenderTaskStatus, nextPollAt: now, updatedAt: now })
    .where(eq(imageRenderTask.id, id));
}

/** The request finished on its own (delivered or failed inside the request):
 *  close the row so the sweeper never touches it. */
export async function closeRenderTask(id: string, status: "delivered" | "failed", imageId: string | null): Promise<void> {
  await db
    .update(imageRenderTask)
    .set({ status, imageId, nextPollAt: null, updatedAt: nowMs() })
    .where(eq(imageRenderTask.id, id));
}

/** Does a LIVE (running/pending) task still own a render for this origin?
 *  The creator build asks before treating a long-`running` portrait as a dead
 *  runner (audit C-M1): the handoff marker is the task row itself, not a flag
 *  in some process's memory. userId-scoped like every other read here. */
export async function hasLiveRenderTask(userId: string, origin: ImageRenderTaskOrigin, originRef: string): Promise<boolean> {
  return (await countLiveRenderTasks(userId, origin, originRef)) > 0;
}

/** How many of one origin's renders are still open. A portrait batch owes N
 *  candidates, so "is anything live?" is not enough: it needs the COUNT to know
 *  how many renders a resumed pass still has to start. */
export async function countLiveRenderTasks(
  userId: string,
  origin: ImageRenderTaskOrigin,
  originRef: string,
): Promise<number> {
  const rows = await db
    .select({ id: imageRenderTask.id })
    .from(imageRenderTask)
    .where(
      and(
        eq(imageRenderTask.userId, userId),
        eq(imageRenderTask.origin, origin),
        eq(imageRenderTask.originRef, originRef),
        inArray(imageRenderTask.status, ["running", "pending"] satisfies ImageRenderTaskStatus[]),
      ),
    );
  return rows.length;
}

export type RenderTaskView =
  | { status: "pending" }
  | { status: "delivered"; image: { id: string; url: string; tileUrl: string; viewUrl: string } }
  | { status: "failed" | "expired"; message: string };

/** The client's poll — userId-scoped, so a foreign ref is the same null as an
 *  unknown one (isolation rule 6). Resolves the delivered image to its humane
 *  ref + URL the way POST /api/images would have. */
export async function findUserRenderTask(userId: string, ref: string): Promise<RenderTaskView | null> {
  const rows = await db
    .select({ status: imageRenderTask.status, imageId: imageRenderTask.imageId, error: imageRenderTask.error })
    .from(imageRenderTask)
    .where(and(eq(imageRenderTask.userId, userId), eq(imageRenderTask.shortId, ref)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  switch (row.status as ImageRenderTaskStatus) {
    case "running":
    case "pending":
      if (!row.imageId) return { status: "pending" };
      // falls through — the bytes landed; only the close is outstanding (audit S3).
    case "delivered": {
      if (!row.imageId) return { status: "failed", message: "Something went wrong on our side." };
      const imgs = await db
        .select({ shortId: generatedImage.shortId, hash: generatedImage.hash })
        .from(generatedImage)
        .where(and(eq(generatedImage.userId, userId), eq(generatedImage.id, row.imageId)))
        .limit(1);
      const img = imgs[0];
      if (!img) return { status: "failed", message: "Something went wrong on our side." };
      return { status: "delivered", image: { id: img.shortId, ...imageTierUrls(img.hash) } };
    }
    case "failed":
      return { status: "failed", message: row.error ?? "Something went wrong on our side." };
    case "expired":
      return { status: "expired", message: "The image model took too long to answer. Try again in a moment." };
  }
}

type TaskRow = typeof imageRenderTask.$inferSelect;

/** Lease one due row (studio-queue shape): running rows past their adoption
 *  time, pending rows past their next poll. */
async function leaseDueTask(now: number): Promise<TaskRow | null> {
  const res = await db.execute<TaskRow>(sql`
    UPDATE ${imageRenderTask}
    SET next_poll_at = ${now + LEASE_MS}, attempts = attempts + 1, updated_at = ${now}
    WHERE id = (
      SELECT id FROM ${imageRenderTask}
      WHERE status IN ('running', 'pending') AND next_poll_at IS NOT NULL AND next_poll_at <= ${now}
      ORDER BY next_poll_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *
  `);
  const raw = res.rows[0];
  if (!raw) return null;
  // db.execute returns snake_case columns — map the few the sweeper reads.
  const r = raw as unknown as Record<string, unknown>;
  return {
    id: String(r.id),
    shortId: String(r.short_id),
    provider: String(r.provider),
    taskId: String(r.task_id),
    endpointId: String(r.endpoint_id),
    userId: String(r.user_id),
    modelId: String(r.model_id),
    reserveId: (r.reserve_id as string | null) ?? null,
    characterLineageId: (r.character_lineage_id as string | null) ?? null,
    personaId: (r.persona_id as string | null) ?? null,
    origin: String(r.origin),
    originRef: (r.origin_ref as string | null) ?? null,
    sessionId: (r.session_id as string | null) ?? null,
    flowId: String(r.flow_id),
    flowName: (r.flow_name as string | null) ?? null,
    prompt: String(r.prompt),
    userPrompt: (r.user_prompt as string | null) ?? null,
    negative: (r.negative as string | null) ?? null,
    params: r.params,
    status: String(r.status),
    attempts: Number(r.attempts),
    nextPollAt: r.next_poll_at == null ? null : Number(r.next_poll_at),
    imageId: (r.image_id as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    submittedAt: Number(r.submitted_at),
    updatedAt: Number(r.updated_at),
    chatId: (r.chat_id as string | null) ?? null,
    anchorIndex: r.anchor_index == null ? null : Number(r.anchor_index),
  };
}

function contextOf(row: TaskRow, model: ImageModel, params: GeneratedImageParams): DeliveryContext {
  return {
    userId: row.userId,
    model,
    characterLineageId: row.characterLineageId,
    personaId: row.personaId,
    prompt: row.prompt,
    userPrompt: row.userPrompt,
    negative: row.negative,
    positive: [model.qualityPrefix, row.prompt].filter(Boolean).join(", "),
    negativeComposed: [model.negativeDefault, row.negative].filter(Boolean).join(", "),
    params,
    reserveId: row.reserveId,
    sessionId: row.sessionId ?? undefined,
    flowId: row.flowId,
    flowName: row.flowName ?? undefined,
    startedAt: row.submittedAt,
    chatId: row.chatId,
    anchorIndex: row.anchorIndex,
  };
}

async function finish(row: TaskRow, status: ImageRenderTaskStatus, imageId: string | null, error: string | null): Promise<void> {
  await db
    .update(imageRenderTask)
    .set({ status, imageId, error, nextPollAt: null, updatedAt: nowMs() })
    .where(eq(imageRenderTask.id, row.id));
}

export interface RenderTaskSweepResult {
  polled: number;
  delivered: number;
  failed: number;
  expired: number;
}

/** One tick. Never throws (the reconcile tick must survive it). */
export async function sweepImageRenderTasks(now = nowMs()): Promise<RenderTaskSweepResult> {
  const out: RenderTaskSweepResult = { polled: 0, delivered: 0, failed: 0, expired: 0 };
  for (let i = 0; i < SWEEP_BATCH; i++) {
    let row: TaskRow | null;
    try {
      row = await leaseDueTask(now);
    } catch (err) {
      console.error("[image-render-tasks] lease failed (will retry next tick):", err);
      return out;
    }
    if (!row) break;
    out.polled += 1;
    try {
      const outcome = await sweepOne(row, now);
      if (outcome !== "polled") out[outcome] += 1; // `polled` already counted the lease
    } catch (err) {
      // Left leased; the next tick retries after LEASE_MS — until the row's
      // retention window closes, which `sweepOne` decides before any load.
      reportError("images.render-tasks/sweep", err, { taskId: row.taskId, provider: row.provider });
    }
  }
  return out;
}

async function sweepOne(row: TaskRow, now: number): Promise<"delivered" | "failed" | "expired" | "polled"> {
  if (row.imageId) {
    // Already delivered (image_id is written with the row) — the close or the
    // origin attach is what did not land. Finish those; never render again.
    const imgs = await db
      .select({ shortId: generatedImage.shortId })
      .from(generatedImage)
      .where(and(eq(generatedImage.userId, row.userId), eq(generatedImage.id, row.imageId)))
      .limit(1);
    const ref = imgs[0]?.shortId;
    if (ref) await attachOrigin(row, row.imageId, ref);
    await finish(row, "delivered", row.imageId, null);
    await notifyOriginDelivered(row, row.imageId);
    return "delivered";
  }
  // Expiry is decided from the ROW, before anything that can throw (audit S7):
  // the catalog load below fails hard when the doc is undecryptable after a
  // key rotation, and a throw leaves the row leased for the next tick. Decided
  // after the load, that row re-alerted every lease forever; decided here, it
  // terminates once the window closes. The job's own `executionTimeout` is the
  // same window, so an uncancellable job still dies on the provider on time.
  const expired = now - row.submittedAt > TASK_RETENTION_MS;
  let cfg: Awaited<ReturnType<typeof loadImageCatalog>>;
  try {
    cfg = await loadImageCatalog();
  } catch (err) {
    if (!expired) throw err; // left leased; bounded by `expired` above
    reportError("images.render-tasks/catalog", err, { taskId: row.taskId, provider: row.provider });
    cfg = null;
  }
  const model = cfg?.catalog.find((m) => m.id === row.modelId);
  const params = generatedImageParamsSchema.safeParse(row.params);
  if (!model || !params.success) {
    // Nothing to deliver against — release the hold, record the failure.
    if (row.reserveId) await releaseReserve(row.userId, row.reserveId).catch(() => {});
    const status = expired ? "expired" : "failed";
    await finish(row, status, null, expired ? null : "Something went wrong on our side.");
    await notifyOriginFailure(row, expired ? "generation_timeout" : "generation_failed");
    if (!expired) {
      reportError("images.render-tasks/orphan", new Error(`task ${row.id}: model ${row.modelId} gone or params unparseable`));
    }
    return status;
  }
  const ctx = contextOf(row, model, params.data);
  const track: { stage: RenderStage; hash: string | null } = { stage: "generate", hash: null };
  const apiKey = await imageCredentialKey(model);

  if (expired) {
    await cancelRenderTask(model.backend, apiKey, row.taskId).catch(() => {});
    const timeout = new Error("Runpod generation timed out (task expired)");
    timeout.name = "TimeoutError";
    await recordRenderFailure(ctx, timeout, track);
    await finish(row, "expired", null, null);
    await notifyOriginFailure(row, "generation_timeout");
    postDiscordBilling(
      `⏱ **[${process.env.CHAR_ENV || "dev"}] image task expired** — provider ${row.provider} job ${row.taskId} never completed in ${Math.round(TASK_RETENTION_MS / 60_000)} min; hold released.`,
    );
    return "expired";
  }

  const poll = await pollRenderTask(model.backend, apiKey, row.taskId);
  if (poll.state === "pending") {
    // Still running: hand the lease back early so the next read is soon.
    const t = nowMs();
    await db
      .update(imageRenderTask)
      .set({ nextPollAt: t + POLL_INTERVAL_MS, updatedAt: t })
      .where(eq(imageRenderTask.id, row.id));
    return "polled";
  }
  if (poll.state === "failed") {
    await recordRenderFailure(ctx, new Error(poll.reason), track);
    await finish(row, "failed", null, "Something went wrong on our side.");
    await notifyOriginFailure(row, "generation_failed");
    return "failed";
  }

  // COMPLETED: the same tail as an in-request delivery.
  let result: Awaited<ReturnType<typeof deliverRenderedImage>>;
  try {
    result = await deliverRenderedImage(ctx, poll.bytes, track, row.id);
  } catch (err) {
    const failure = await recordRenderFailure(ctx, err, track);
    await finish(row, "failed", null, failure.message);
    await notifyOriginFailure(row, "generation_failed");
    return "failed";
  }
  if (!result.ok) {
    // screen_refused: refunded + purged inside the tail; surface the reason.
    await finish(row, "failed", null, result.message);
    await notifyOriginFailure(row, result.code);
    return "failed";
  }
  await attachOrigin(row, result.id, result.ref);
  await finish(row, "delivered", result.id, null);
  await notifyOriginDelivered(row, result.id);
  return "delivered";
}

/** Origin attach BEFORE the task's terminal status (theme T2): a task closed
 *  `delivered` with its origin never told is a stranded turn/member with
 *  nothing left to retry. Idempotent (the studio append dedupes on image id,
 *  the build attach returns on a `done` portrait) because a re-leased row with
 *  `image_id` runs it again. Never throws past its catch. */
async function attachOrigin(row: TaskRow, imageId: string, imageRef: string): Promise<void> {
  if (row.origin === "studio_turn" && row.originRef) {
    await attachDeliveredStudioImage(row.userId, row.originRef, imageId).catch((err: unknown) =>
      reportError("images.render-tasks/attach", err, { turnId: row.originRef }),
    );
  }
  if (row.origin === "creator_build" && row.originRef) {
    // The build's pass ended long ago; this applies the avatar, lands the
    // portrait section and flips the member ready.
    await attachDeliveredBuildPortrait(row.userId, row.originRef, imageRef).catch((err: unknown) =>
      reportError("images.render-tasks/attach-build", err, { memberId: row.originRef }),
    );
  }
}

/** Every non-delivery exit of `sweepOne` tells its origin, so a handed-off
 *  render can never leave a member stuck `running` or a batch stuck `queued` —
 *  those states are what make the sheet and the cast cell keep watching. A
 *  failed portrait is a settled portrait: the build flips ready with an inline
 *  retry, and a batch closes short with its hold already released.
 *
 *  Called AFTER `finish` in every branch, which is what lets the batch settle
 *  read the true remainder (its own row is terminal by then). */
async function notifyOriginFailure(row: TaskRow, code: string): Promise<void> {
  if (row.origin === "creator_build" && row.originRef) {
    await failBuildPortrait(row.userId, row.originRef, code).catch((err: unknown) =>
      reportError("images.render-tasks/fail-build", err, { memberId: row.originRef }),
    );
  }
  if (row.origin === "portrait_batch" && row.originRef) {
    await failBatchRender(row.userId, row.originRef, code).catch((err: unknown) =>
      reportError("images.render-tasks/fail-batch", err, { batchId: row.originRef }),
    );
  }
}

/** The delivery twin of `notifyOriginFailure`, and the one hook that must run
 *  after the terminal write rather than before it: a batch closes on "no open
 *  render left", which is only true once THIS row is `delivered`. The member
 *  attach stays in `attachOrigin` (theme T2) — it has no such condition. */
async function notifyOriginDelivered(row: TaskRow, imageId: string): Promise<void> {
  if (row.origin !== "portrait_batch" || !row.originRef) return;
  await attachDeliveredBatchImage(row.userId, row.originRef, imageId).catch((err: unknown) =>
    reportError("images.render-tasks/attach-batch", err, { batchId: row.originRef }),
  );
}
