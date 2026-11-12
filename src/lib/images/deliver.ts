// The delivery tail of an image generation — screen → store → record → settle —
// and its failure bookkeeping, extracted from generate.ts so the SAME code runs
// whether the bytes arrived inside the request or were reclaimed later by the
// render-task sweeper (novita-outage-2026-08-28.md §6.2). Everything below the
// provider call is provider-blind and request-blind: it takes a context that
// both callers can materialize (generate.ts from its locals, the sweeper from
// the image_render_task row).
//
// Money: settle/release live here because they are the end of the tail. A
// reserve that already EXPIRED still settles (wallet.ts skips only released/
// settled), which is what lets a late delivery bill without a re-reserve.

import { createHash, randomUUID } from "crypto";
import sharp from "@/lib/images/sharp";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import { recordSettleInputs, releaseReserve, settleTurn, type DebitCogs } from "@/lib/billing/wallet";
import { putBlob } from "@/lib/images/blobs";
import { recordRateHit } from "@/lib/rate-limit";
import { IMAGE_LEDGER_META_KIND, type ImageModel } from "@/lib/images/image-catalog";
import type { GenerateImageResult } from "@/lib/images/generate";
import { screenGeneratedImage } from "@/lib/images/screen";
import { deleteBlobIfUnreferenced, insertGeneratedImage, type GeneratedImageParams } from "@/lib/images/store";
import { encodeMaster, putTile, putView } from "@/lib/images/derivatives";
import { imagePath } from "@/lib/images/urls";
import { isTimeoutError, logUpstreamError } from "@/lib/inference/upstream-error";
import { nowMs } from "@/lib/now";
import { reportError } from "@/lib/report-error";
import { unlockAchievement } from "@/lib/achievements/unlock";
import { traceGeneration } from "@/lib/prompts/platform";

/** Which step of the flow failed — separates "the image model is down" from
 *  "R2 is down" from "the screen model times out" for the operator. */
export type RenderStage = "generate" | "store" | "screen" | "record";

/** Everything the tail needs, request-free. */
export interface DeliveryContext {
  userId: string;
  model: ImageModel;
  characterLineageId: string | null;
  personaId: string | null;
  /** The FINAL prompt / negative the renderer and the screen saw (what the
   *  row's `prompt` stores: after the anchor, or the studio's composed one). */
  prompt: string;
  /** The words the user typed — the only prompt shown back to them (VT-100).
   *  Null when a render had none (a portrait written from the card). */
  userPrompt: string | null;
  negative: string | null;
  /** The composed prompt pair actually sent upstream (prefix + defaults). */
  positive: string;
  negativeComposed: string;
  /** What the generated_image row records — dims, seed, reference provenance. */
  params: GeneratedImageParams;
  reserveId: string | null;
  sessionId: string | undefined;
  flowId: string;
  flowName: string | undefined;
  /** When the generation started — latency for analytics/traces. */
  startedAt: number;
  /** Chat image mode: where the result card sits (generated_image.chat_id /
   *  anchor_index). Unset for every other origin. */
  chatId?: string | null;
  anchorIndex?: number | null;
}

const referenceOf = (ctx: DeliveryContext) => ctx.params.referenceImageId != null;

/** The bytes are the truth about size, not the request. A provider may return a
 *  resolution it was not asked for — Venice's `lustify-*` rows always come back
 *  exactly 1.5× (832×1216 → 1248×1824, same price; image-provider-options.md
 *  §3a) — and `params` is read back as the REAL dims of an owned image twice
 *  over: as the provenance record, and as the reference dims a later img2img
 *  render derives its size from (generate.ts). So it records what ARRIVED.
 *  Provider-blind on purpose: this is every provider's contract, not a Venice
 *  patch. Undecodable bytes keep the requested dims — the screen below is what
 *  rejects garbage, not this. */
export async function withDecodedDims(params: GeneratedImageParams, bytes: Uint8Array): Promise<GeneratedImageParams> {
  try {
    const { width, height } = await sharp(Buffer.from(bytes)).metadata();
    return width && height ? { ...params, width, height } : params;
  } catch {
    return params;
  }
}

/** Steps 6–9. Throws on store/screen/record failure with `track.stage` set to
 *  the failing step — the caller hands the error to `recordRenderFailure`. */
export async function deliverRenderedImage(
  ctx: DeliveryContext,
  bytes: Uint8Array,
  track: { stage: RenderStage; hash: string | null },
  /** The durable task this render belongs to, if any — its `image_id` is
   *  written in the record step's transaction (audit S3). */
  renderTaskId: string | null = null,
): Promise<GenerateImageResult> {
  const { userId, model } = ctx;

  // 5b. The master: the provider's (PNG) render re-encoded to the store's
  // WebP master FIRST, so the hash, the screen and the stored object are all
  // the same bytes — the identity of the image is sha256 of what we keep.
  const master = await encodeMaster(bytes);
  const hash = createHash("sha256").update(master).digest("hex");
  const params = await withDecodedDims(ctx.params, master);

  // 6. Screen — throws on ANY failure (fail-closed; the caller refunds,
  // delivers nothing). Runs BEFORE the store (audit S10): the classifier reads
  // bytes, not a URL, so nothing refused or unscreened ever reaches R2 — a
  // crash between a put and its purge used to leave unscreened bytes with no
  // row pointing at them, and no orphan sweep exists.
  track.stage = "screen";
  const raw = await screenGeneratedImage({
    bytes: master,
    prompt: ctx.prompt,
    hintTag: model.hintTag,
    userId,
    sessionId: ctx.sessionId,
    flowId: ctx.flowId,
    flowName: ctx.flowName,
  });

  // POLICY (code-only, never the prompt): this is an adults-only platform, so
  // the apparent-minor axis is the ONE thing that blocks. A refusal on any
  // other axis is DOWNGRADED to `flag` and delivered, marked explicit and
  // carrying the classifier's reason for the review queue.
  //
  // The downgrade has to happen in the STORED verdict, not just the branch
  // below: `refuse` is the tombstone value seven read sites filter on
  // (provenance, /img/[hash], the library, studio, publishing), so a stored
  // `refuse` is an image we would then refuse to serve back.
  //
  // Why this exists: the screen was refusing our own safe output (a clothed
  // portrait, refused as "a recognizable real person in an intimate context")
  // while passing fully explicit renders. An over-eager judgement on a soft
  // axis must cost a label, not the image. Applied BEFORE the row is written,
  // so the downgrade is what gets stored — and a real block keeps `refuse` on
  // the row, which is both the abuse trail and the tombstone that makes it
  // unservable. A `refuse` surviving this line is, by construction, a minor one.
  //
  // And the other direction (audit S5): `minor: true` is the block, whatever
  // verdict the judge wrote beside it — a `{ verdict: "flag", minor: true }`
  // must never be stored as a deliverable row.
  const screen = raw.minor
    ? { ...raw, verdict: "refuse" as const, explicit: true }
    : raw.verdict === "refuse"
      ? { ...raw, verdict: "flag" as const, explicit: true }
      : raw;

  // 7. Content-addressed store (idempotent: same bytes → same key). Skipped
  // for a refusal: the row below keeps the hash as the abuse trail, the bytes
  // are never retained.
  if (screen.verdict !== "refuse") {
    track.stage = "store";
    track.hash = hash;
    await putBlob(hash, master);
    // 7b. Tile + view derivatives beside it — best-effort (never throw); the
    // serving route falls back to the master. Same key namespace, same purge
    // lifecycle (`imageObjectKeys`). The master above is the only write that
    // can fail the delivery.
    await putTile(hash, master);
    await putView(hash, master);
  }

  // 8. Record. The row stores the user's FINAL prompt (no quality prefix) and
  // the exact upstream params, screen verdict + classifier-stamped explicit.
  track.stage = "record";
  const id = randomUUID();
  const ref = await insertGeneratedImage({
    id,
    userId,
    characterLineageId: ctx.characterLineageId,
    personaId: ctx.personaId,
    hash,
    modelId: model.id,
    prompt: ctx.prompt,
    userPrompt: ctx.userPrompt,
    negative: ctx.negative,
    params,
    explicit: screen.explicit,
    screenVerdict: screen.verdict,
    screenReason: screen.reason,
    createdAt: nowMs(),
    chatId: ctx.chatId ?? null,
    anchorIndex: ctx.anchorIndex ?? null,
  }, screen.verdict === "refuse" ? null : renderTaskId);

  // Achievement: the first STUDIO image stored — a sessionId marks a studio
  // render (same discriminator as the spend attribution below); creator
  // portrait batches and chat renders don't count, nor does a refused row.
  if (ctx.sessionId && screen.verdict !== "refuse") void unlockAchievement(userId, "first_image");

  const durationMs = Date.now() - ctx.startedAt;
  void recordEvent({
    userId,
    name: "image_generated",
    props: {
      model_id: model.id,
      verdict: screen.verdict,
      explicit: screen.explicit,
      latency_ms: durationMs,
      // img2img adoption signal (slice 3) — provenance lives in params;
      // this makes it visible to /admin/analytics without SQL on jsonb.
      reference: referenceOf(ctx),
      // Join keys (Layer 3) — tie the image to its parent flow/subject.
      character_id: ctx.characterLineageId ?? undefined,
      session_id: ctx.sessionId,
      flow: ctx.flowName,
    },
  });
  // PostHog mirror (pg:false — the PG row above IS the durable copy). A
  // refusal is the screen doing its job → job_failed/screen_blocked.
  emitJobEvent(
    userId,
    screen.verdict === "refuse" ? "job_failed" : "job_succeeded",
    {
      kind: "image",
      job_id: ctx.flowId,
      model: model.id,
      character_id: ctx.characterLineageId ?? undefined,
      session_id: ctx.sessionId,
      duration_ms: durationMs,
      ...(screen.verdict === "refuse" ? { reason: "screen_blocked" as const } : {}),
    },
    { pg: false },
  );

  if (screen.verdict === "refuse") {
    // Refund, KEEP the row (hash + prompt + verdict = the abuse trail; excluded
    // from provenance and every listing). The bytes were never stored (step 7),
    // and the user pays nothing.
    if (ctx.reserveId) await releaseReserve(userId, ctx.reserveId).catch(() => {});
    // The refund is unconditional; the STRIKE is what bounds it (CH-M2).
    await recordRateHit("image_refusal", userId);
    return {
      ok: false,
      code: "screen_refused",
      // The refund sentence is NOT repeated here: the UI owns "You were not
      // charged." as its own (green) line on both refusal and failure, bound to
      // these two branches — the ones that actually release the hold.
      message: screen.reason ?? "The content check couldn't allow this prompt.",
    };
  }

  // 9. Settle — durable anchor FIRST (awaited), so a lost debit is finished by
  // the reconciler instead of abandoned (chat-billing's load-bearing ordering).
  // COGS stamp (audit G2): the operator-measured per-image cost from the image
  // catalog puts image debits into margin analytics and under the
  // negative-margin anomaly.
  if (ctx.reserveId) {
    const settleMeta = {
      kind: IMAGE_LEDGER_META_KIND,
      imageId: id,
      modelId: model.id,
      // Spend attribution (spend-categories.ts): a sessionId marks this as a
      // Studio image; characterId feeds drill-down labels. Omitted when absent —
      // historical rows have neither and categorize as plain "images".
      ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      ...(ctx.characterLineageId ? { characterId: ctx.characterLineageId } : {}),
    };
    // Plan R4: a null `costMicroPerImage` is a stated "none", never a silent
    // drop; the catalog rejects a live model without a measured cost.
    // The screen's ACTUAL cost joins the render's: the price the user paid is
    // all-in (screen-price.ts), so the COGS must be too, or the realized-margin
    // sweep reads 3× on a row that netted 2.4× (billing audit F2).
    const cogs: DebitCogs =
      model.costMicroPerImage != null
        ? { kind: screen.costKnown ? "measured" : "estimated", baseCostMicro: model.costMicroPerImage + screen.costMicro }
        : { kind: "none", reason: `image model ${model.id} declares no costMicroPerImage` };
    await recordSettleInputs({
      userId,
      reserveId: ctx.reserveId,
      actualCostMicro: model.priceMicroPerImage,
      cogs,
      meta: settleMeta,
    }).catch((e: unknown) => reportError("images.deliver/settle-anchor", e, { reserveId: ctx.reserveId, imageId: id }));
    // Neither failure fails the delivery (the image is already the user's) —
    // but both reach the error backend (audit S13): a lost anchor is what the
    // reconciler replays, and a lost debit is money.
    await settleTurn({
      userId,
      reserveId: ctx.reserveId,
      actualCostMicro: model.priceMicroPerImage,
      cogs,
      meta: settleMeta,
    }).catch((e: unknown) => reportError("images.deliver/settle", e, { reserveId: ctx.reserveId, imageId: id }));
  }

  // Mirror the render to the prompt platform — prompt in, image HASH out
  // (never bytes). Cost = the catalog's per-image render COGS + the screen's.
  const allInCogsMicro = model.costMicroPerImage != null ? model.costMicroPerImage + screen.costMicro : null;
  traceGeneration({
    private: false,
    userId,
    task: "image_render",
    model: model.id,
    input: ctx.negativeComposed ? `${ctx.positive}\nNEGATIVE: ${ctx.negativeComposed}` : ctx.positive,
    output: hash,
    sessionId: ctx.sessionId,
    flowId: ctx.flowId,
    flowName: ctx.flowName,
    costMicro: allInCogsMicro,
    durationMs,
    metadata: {
      hash,
      imageId: id,
      provider: model.backend.provider,
      width: params.width,
      height: params.height,
      referenceImageId: ctx.params.referenceImageId ?? null,
      screenVerdict: screen.verdict,
    },
  });
  return {
    ok: true,
    id,
    ref,
    hash,
    url: imagePath(hash),
    explicit: screen.explicit,
    verdict: screen.verdict,
    costMicro: allInCogsMicro,
  };
}

/** The failure half: provider failure / timeout / screen failure / storage
 *  failure → full refund (the hold was never debited), no orphaned bytes,
 *  the durable analytics row, the PostHog mirror, the ERROR trace. Never
 *  leaks upstream detail to the client. */
export async function recordRenderFailure(
  ctx: DeliveryContext,
  err: unknown,
  track: { stage: RenderStage; hash: string | null },
): Promise<Extract<GenerateImageResult, { ok: false }>> {
  const { userId, model } = ctx;
  const timedOut = isTimeoutError(err);
  const durationMs = Date.now() - ctx.startedAt;
  logUpstreamError("images.generate", timedOut ? "timeout" : null, err, {
    stage: track.stage,
    model: model.id,
    code: timedOut ? "timeout" : "failed",
    duration_ms: durationMs,
  });
  // The durable, queryable half (images have no run log of their own): the
  // same analytics sink that records every success, so a failure spike is
  // visible next to the volume it happened in — not only in the error backend.
  void recordEvent({
    userId,
    name: "image_generation_failed",
    props: {
      model_id: model.id,
      stage: track.stage,
      code: timedOut ? "timeout" : "failed",
      latency_ms: durationMs,
      reference: referenceOf(ctx),
      character_id: ctx.characterLineageId ?? undefined,
      session_id: ctx.sessionId,
      flow: ctx.flowName,
    },
  });
  emitJobEvent(
    userId,
    "job_failed",
    {
      kind: "image",
      job_id: ctx.flowId,
      model: model.id,
      character_id: ctx.characterLineageId ?? undefined,
      session_id: ctx.sessionId,
      reason: timedOut ? "timeout" : "provider_error",
      code: track.stage,
      duration_ms: durationMs,
    },
    { pg: false },
  );
  // A provider/screen/storage failure may still have spent provider money —
  // mirror it as an ERROR trace so it's visible beside the successes.
  traceGeneration({
    private: false,
    userId,
    task: "image_render",
    model: model.id,
    input: ctx.prompt,
    output: null,
    sessionId: ctx.sessionId,
    flowId: ctx.flowId,
    flowName: ctx.flowName,
    durationMs,
    level: "ERROR",
    statusMessage: `${track.stage}: ${timedOut ? "timeout" : "failed"}`,
    metadata: { provider: model.backend.provider, stage: track.stage, reference: referenceOf(ctx) },
  });
  if (track.hash) await deleteBlobIfUnreferenced(track.hash).catch(() => {});
  if (ctx.reserveId) await releaseReserve(userId, ctx.reserveId).catch(() => {});
  return {
    ok: false,
    code: "generation_failed",
    timedOut,
    // The "not charged" line is the UI's, in green. A timeout is the one
    // failure the user can act on (retry costs them nothing).
    message: timedOut ? "The image model took too long to answer. Try again in a moment." : "Something went wrong on our side.",
  };
}
