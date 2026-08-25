// The metered image-generation flow (community slice 2b — image-generator.md §5).
// ONE entry point, `generateImage`, is the enforcement boundary; the API route is
// a thin HTTP mapper over it. Ordered gates, each a typed error the client can
// render:
//
//   0. kill switch                — CHAR_IMAGE_GENERATION=off disables without a deploy.
//   1. subject ownership          — lineage/persona scoped by userId; a foreign or
//                                   absent id is the SAME miss (cross-user probe
//                                   indistinguishable — isolation rule 6).
//   2. catalog resolve            — enabled model or model_unavailable.
//   3. rate limit                 — per-user bucket; a click spends money.
//   4. RESERVE the full price     — the wallet gate (billing/timing.ts ordering).
//   5. generate (Novita, 90 s)    — CHAR_FAKE_IMAGE fakes only the provider HTTP.
//   6. store bytes                — sha256 → content-addressed blob (idempotent).
//   7. SCREEN (§10.1, fail-closed)— verdict + explicit stamped; refuse → refund,
//                                   bytes purged, row KEPT as the abuse trail.
//   8. record the row             — the provenance registry entry (§10.2).
//   9. SETTLE (anchor-then-debit) — or RELEASE on any failure: the user is never
//                                   charged for anything not delivered.
//
// Money trail: the ledger debit's refId is the reserve id (wallet idempotency);
// meta carries { kind: "image_generation", imageId, modelId }. A leaked reserve
// (process death mid-flow) is caught by the existing wallet reconciler.

import { createHash, randomUUID } from "crypto";
import { disabledEnv, numEnv } from "@/lib/env-flags";
import { getLineage } from "@/lib/characters/character-store";
import { getPersonaById } from "@/lib/personas/personas";
import {
  resolveImageModel,
  imageCredentialKey,
  IMAGE_LEDGER_META_KIND,
  IMAGE_RESERVE_MODEL_PREFIX,
} from "@/lib/images/image-catalog";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  recordSettleInputs,
  releaseReserve,
  reserveForTurn,
  settleTurn,
  type DebitCogs,
} from "@/lib/billing/wallet";
// The provider-agnostic seam. `generate.ts` must never name a provider — adding
// one is a catalog id + a `providers/*` module + a case in renderImage's switch.
import { renderImage, IMG2IMG_STRENGTH } from "@/lib/images/render";
import { acquireImageSlot, BUSY_RETRY_AFTER_SEC } from "@/lib/images/concurrency";
import { screenGeneratedImage } from "@/lib/images/screen";
import { traceGeneration } from "@/lib/prompts/platform";
import { getBlob, putBlob } from "@/lib/images/blobs";
import { findUserImageById } from "@/lib/images/library";
import {
  insertGeneratedImage,
  deleteBlobIfUnreferenced,
  generatedImageParamsSchema,
} from "@/lib/images/store";
import { imagePath } from "@/lib/images/urls";
import { isTimeoutError, logUpstreamError } from "@/lib/inference/upstream-error";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import { nowMs } from "@/lib/now";
import { assertNever } from "@/lib/utils";
// Type-only (erased): the ONE orientation union lives in the pure studio schema.
import type { StudioOrientation } from "@/lib/studio/studio-schema";

// Per-user brake on the generate button (spec §5: seed 5/min — a knob, not a
// constant). Same bucket machinery as every other limited action.
const PER_MIN = numEnv(process.env.CHAR_IMAGE_RATE_PER_MIN, 5);
const PER_DAY = numEnv(process.env.CHAR_IMAGE_RATE_PER_DAY, 200);

export type GenerateImageErrorCode =
  | "feature_disabled"
  | "subject_not_found"
  | "model_unavailable"
  | "rate_limited"
  // Global concurrency cap hit (concurrency.ts §3.1) — a clean 503 +
  // Retry-After instead of unbounded memory growth. Nothing was reserved.
  | "busy"
  | "insufficient_balance"
  | "generation_failed"
  | "screen_refused";

export type GenerateImageResult =
  | {
      ok: true;
      /** INTERNAL row id — what `studio_turn.image_ids` and provenance store. */
      id: string;
      /** The humane SHORT ref: the client-visible image id (§10 A2). */
      ref: string;
      hash: string;
      url: string;
      explicit: boolean;
      verdict: "allow" | "flag";
      /** The catalog's measured per-image COGS (null when unmeasured). Server-
       *  internal — the route never serializes it. A platform-paid caller sums
       *  it into ITS settle's `baseCostMicro` so the spend stays visible to
       *  margin analytics despite having no ledger row of its own. */
      costMicro: number | null;
    }
  | {
      ok: false;
      code: GenerateImageErrorCode;
      message: string;
      /** generation_failed because the provider missed its deadline — the one
       *  failure a caller may sensibly retry (the hold was released). */
      timedOut?: boolean;
      retryAfterSec?: number;
      requiredMicro?: number;
      availableMicro?: number;
    };

export interface GenerateImageInput {
  modelId: string;
  /** Flow grouping for the platform trace (`studio:<id>` / `build:<memberId>`).
   *  SERVER-INTERNAL (like platformPaid) — never parsed from a route body. */
  sessionId?: string;
  /** Parent flow trace (studio turn / creator build). SERVER-INTERNAL. When
   *  absent, generateImage mints its own flow so render + screen still nest
   *  as one "image_generation" tree. See `TaskRunTrace.flowId`. */
  flowId?: string;
  flowName?: string;
  characterLineageId?: string;
  personaId?: string;
  /** The FINAL user-approved prompt (post-wand). Stored verbatim on the row. */
  prompt: string;
  negative?: string;
  seed?: number;
  /** Studio framing: swaps/averages the model's configured dims. Absent =
   *  the catalog's native (portrait) dims — every pre-studio caller. */
  orientation?: StudioOrientation;
  /** Studio ↪ Reference (img2img): id of an image the SAME user owns. Resolved
   *  server-side here — foreign/refused/absent all fail identically, and a
   *  reference deleted between queueing and generating fails as
   *  generation_failed BEFORE any money is held. When set, render dims follow
   *  the reference (img2img geometry), overriding `orientation`. */
  /** The INTERNAL id of an owned image. Callers resolve the client's humane
   *  ref before they get here — this is re-read for ownership + liveness. */
  referenceImageId?: string;
  /**
   * PLATFORM-paid render (Creator v2 slice 3: the build's first portrait is
   * included in the flat build price). Skips the wallet reserve/settle AND the
   * per-user rate bucket — the caller already gated the spend and initiates at
   * most one render per build. Everything else runs unchanged: concurrency
   * slot, fail-closed screening, provenance, the `generated_image` row. The
   * caller reads `costMicro` off the ok result and carries the COGS into its
   * own settle meta. Server-internal only — never reachable from a route body.
   */
  platformPaid?: boolean;
  /** Provider wall-clock budget override (default GENERATION_TIMEOUT_MS).
   *  SERVER-INTERNAL: a detached queue runner (creator build) can afford a
   *  longer wait than an interactive request; must stay far inside
   *  RESERVE_TTL_MIN. Never parsed from a route body. */
  timeoutMs?: number;
}

/** The catalog dims are authored portrait-first; orientation reframes them.
 *  Square uses the mean side snapped to /8 (832×1216 → 1024×1024). Exported
 *  for the admin flow playground's row-less render (flow-playground.ts). */
export function renderDims(
  params: { width: number; height: number },
  orientation: StudioOrientation | undefined,
): { width: number; height: number } {
  if (!orientation) return { width: params.width, height: params.height };
  switch (orientation) {
    case "portrait":
      return { width: params.width, height: params.height };
    case "landscape":
      return { width: params.height, height: params.width };
    case "square": {
      const side = Math.round((params.width + params.height) / 2 / 8) * 8;
      return { width: side, height: side };
    }
    default:
      return assertNever(orientation);
  }
}

export async function generateImage(
  userId: string,
  input: GenerateImageInput,
): Promise<GenerateImageResult> {
  if (disabledEnv(process.env.CHAR_IMAGE_GENERATION)) {
    return { ok: false, code: "feature_disabled", message: "Image generation is currently unavailable." };
  }

  // 1. Subject ownership — every generated image roots in exactly one owned
  // subject (§10.2). The route's zod enforces exactly-one; here the id must
  // resolve UNDER THIS USER or it doesn't exist.
  const subjectOk = input.characterLineageId
    ? (await getLineage(userId, input.characterLineageId)) !== null
    : input.personaId
      ? (await getPersonaById(userId, input.personaId)) !== null
      : false;
  if (!subjectOk) {
    return { ok: false, code: "subject_not_found", message: "Character or persona not found." };
  }

  // 2. Catalog resolve (enabled models only — the display-name seam).
  const model = await resolveImageModel(input.modelId);
  if (!model) {
    return { ok: false, code: "model_unavailable", message: "This image model is not available." };
  }

  // 2.5. Reference resolve (studio ↪ Reference, img2img). BEFORE the rate
  // limit / slot / reserve: a dead reference must cost nothing — no token, no
  // hold, refund-by-construction. Foreign, refused, and absent are the same
  // miss (isolation rule 6); the id may legitimately be deleted between
  // queueing and generating (image_ids carry no FK by design), so this is a
  // clean generation_failed, never a 500. Bytes are loaded LATE (inside the
  // try) so a missing blob refunds through the normal release path.
  let reference: { id: string; hash: string; dims: { width: number; height: number } | null } | null =
    null;
  if (input.referenceImageId) {
    const ref = await findUserImageById(userId, input.referenceImageId);
    // The reference must be an image OF THIS SUBJECT (product rule: the studio
    // generates around ONE character) — a same-user image of another character,
    // or a persona-rooted image (null lineage), fails exactly like a deleted
    // one. Fail-closed: a persona-subject generation can never take a reference.
    if (!ref || ref.characterLineageId !== (input.characterLineageId ?? null) || !input.characterLineageId) {
      return {
        ok: false,
        code: "generation_failed",
        message: "The reference image is no longer available.",
      };
    }
    // The reference row's recorded params carry its actual render dims —
    // img2img output follows the init image, so they beat model dims +
    // orientation. Parse failure (shouldn't happen) falls back to the model.
    const params = generatedImageParamsSchema.safeParse(ref.params);
    reference = {
      id: ref.id,
      hash: ref.hash,
      dims: params.success ? { width: params.data.width, height: params.data.height } : null,
    };
  }

  // 3. Rate limit — skipped for a platform-paid render (one per build, gated
  // by the build's own money machinery; the bucket is the brake on USER taps).
  if (!input.platformPaid) {
    const rate = await checkRateLimit({
      bucket: "image_generate",
      subject: userId,
      perMin: PER_MIN,
      perDay: PER_DAY,
    });
    if (!rate.ok) {
      return {
        ok: false,
        code: "rate_limited",
        message: `Too many generations — try again in ${rate.retryAfterSec}s (${rate.scope} limit).`,
        retryAfterSec: rate.retryAfterSec,
      };
    }
  }

  // 3.5. Global concurrency slot (§3.1) — after the cheaper per-user rate
  // check, BEFORE the wallet reserve (a rejected request must not take a hold).
  const releaseSlot = acquireImageSlot();
  if (!releaseSlot) {
    return {
      ok: false,
      code: "busy",
      message: "The image queue is full right now — try again in a moment.",
      retryAfterSec: BUSY_RETRY_AFTER_SEC,
    };
  }

  // Everything from here on holds the slot; the finally at the bottom of this
  // function is the ONE release point (success, refusal, throw — all paths).
  try {
  // 4. Reserve the FULL per-image price (known exactly — no pad needed).
  // Platform-paid renders hold nothing: their cost rides the CALLER's settle.
  let reserveId: string | null = null;
  if (!input.platformPaid) {
    const reservation = await reserveForTurn({
      userId,
      maxCostMicro: model.priceMicroPerImage,
      priceKnown: true,
      model: `${IMAGE_RESERVE_MODEL_PREFIX}${model.id}`,
    });
    if (!reservation.ok) {
      return {
        ok: false,
        code: "insufficient_balance",
        message: "Add credit to generate images.",
        requiredMicro: reservation.requiredMicro,
        availableMicro: reservation.availableMicro,
      };
    }
    reserveId = reservation.reserveId;
  }

  const started = Date.now();
  let hash: string | null = null;
  // WHICH step failed. One catch covers provider / storage / screen / DB, and a
  // single generic message over four unrelated failures is unactionable for the
  // user AND for whoever reads the alert — the stage is what separates "the
  // image model is down" from "R2 is down" from "the screen model times out".
  let stage: "generate" | "store" | "screen" | "record" = "generate";
  // Flow nesting: inside a bigger flow (studio turn / build) join it; standalone,
  // mint one so render + screen still render as one "image_generation" tree.
  const flowId = input.flowId ?? randomUUID();
  const flowName = input.flowId != null ? input.flowName : "image_generation";
  try {
    // 5. Generate. Quality prefix + default negatives are CATALOG fields applied
    // here, server-side — never part of (or visible in) the user's prompt.
    const positive = [model.qualityPrefix, input.prompt].filter(Boolean).join(", ");
    const negative = [model.negativeDefault, input.negative].filter(Boolean).join(", ");
    const seed = input.seed ?? -1;
    const dims = reference?.dims ?? renderDims(model.backend.params, input.orientation);
    const apiKey = await imageCredentialKey(model);
    let init: { imageBase64: string; strength: number } | undefined;
    if (reference) {
      const refBytes = await getBlob(reference.hash);
      if (!refBytes) throw new Error(`reference blob missing: ${reference.hash}`);
      // The strength rides ON the request, so the number the provider sends is
      // the number the provenance row below records — one value, not two.
      init = { imageBase64: Buffer.from(refBytes).toString("base64"), strength: IMG2IMG_STRENGTH };
    }
    const bytes = await renderImage(model.backend.provider, apiKey, {
      checkpoint: model.backend.checkpoint,
      prompt: positive,
      negative,
      width: dims.width,
      height: dims.height,
      steps: model.backend.params.steps,
      guidance: model.backend.params.guidance,
      sampler: model.backend.params.sampler,
      seed,
      ...(init ? { init } : {}),
    }, input.timeoutMs);

    // 6. Content-addressed store (idempotent: same bytes → same key).
    stage = "store";
    hash = createHash("sha256").update(bytes).digest("hex");
    await putBlob(hash, bytes);

    // 7. Screen — throws on ANY failure (fail-closed; caught below as a failed
    // generation: refund, bytes purged, nothing delivered).
    stage = "screen";
    const raw = await screenGeneratedImage({
      bytes,
      prompt: input.prompt,
      hintTag: model.hintTag,
      userId,
      sessionId: input.sessionId,
      flowId,
      flowName,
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
    // axis must cost a label, not the image.
    // Applied BEFORE the row is written at step 8, so the downgrade is what gets
    // stored — and conversely a real block keeps `refuse` on the row, which is
    // both the abuse trail and the tombstone that makes it unservable.
    // A `refuse` surviving this line is therefore, by construction, a minor one.
    const screen =
      raw.verdict === "refuse" && !raw.minor
        ? { ...raw, verdict: "flag" as const, explicit: true }
        : raw;

    // 8. Record. The row stores the user's FINAL prompt (no quality prefix) and
    // the exact upstream params, screen verdict + classifier-stamped explicit.
    stage = "record";
    const id = randomUUID();
    const ref = await insertGeneratedImage({
      id,
      userId,
      characterLineageId: input.characterLineageId ?? null,
      personaId: input.personaId ?? null,
      hash,
      modelId: model.id,
      prompt: input.prompt,
      negative: input.negative?.trim() ? input.negative : null,
      params: {
        checkpoint: model.backend.checkpoint,
        ...model.backend.params,
        ...dims,
        seed,
        // Provenance: which owned image seeded this render, at what denoise.
        ...(reference ? { referenceImageId: reference.id, strength: IMG2IMG_STRENGTH } : {}),
      },
      explicit: screen.explicit,
      screenVerdict: screen.verdict,
      screenReason: screen.reason,
      createdAt: nowMs(),
    });

    void recordEvent({
      userId,
      name: "image_generated",
      props: {
        model_id: model.id,
        verdict: screen.verdict,
        explicit: screen.explicit,
        latency_ms: Date.now() - started,
        // img2img adoption signal (slice 3) — provenance lives in params;
        // this makes it visible to /admin/analytics without SQL on jsonb.
        reference: Boolean(reference),
        // Join keys (Layer 3) — tie the image to its parent flow/subject.
        character_id: input.characterLineageId,
        session_id: input.sessionId,
        flow: input.flowName,
      },
    });
    // PostHog mirror (pg:false — this PG row above IS the durable copy). A
    // refusal is the screen doing its job → job_failed/screen_blocked.
    emitJobEvent(
      userId,
      screen.verdict === "refuse" ? "job_failed" : "job_succeeded",
      {
        kind: "image",
        job_id: flowId,
        model: model.id,
        character_id: input.characterLineageId,
        session_id: input.sessionId,
        duration_ms: Date.now() - started,
        ...(screen.verdict === "refuse" ? { reason: "screen_blocked" as const } : {}),
      },
      { pg: false },
    );

    if (screen.verdict === "refuse") {
      // Refund + purge, KEEP the row (hash + prompt + verdict = the abuse
      // trail; excluded from provenance and every listing). No refused imagery
      // is retained, and the user pays nothing.
      await deleteBlobIfUnreferenced(hash);
      if (reserveId) await releaseReserve(userId, reserveId).catch(() => {});
      return {
        ok: false,
        code: "screen_refused",
        // The refund sentence is NOT repeated here: the UI owns "You were not
        // charged." as its own (green) line on both refusal and failure, bound to
        // these two branches — the ones that actually release the hold. Saying it
        // in both places renders it twice.
        message: screen.reason ?? "The content check couldn't allow this prompt.",
      };
    }

    // 9. Settle — durable anchor FIRST (awaited), so a lost debit is finished by
    // the reconciler instead of abandoned (chat-billing's load-bearing ordering).
    // COGS stamp (audit G2): the operator-measured per-image cost from the
    // image catalog (`costMicroPerImage`, the figure image-model-pricing.md
    // prescribes measuring — price is 2× it). Static by nature, but recording it
    // puts image debits into margin analytics (margin-sql's priced-debit subset)
    // and under the negative-margin anomaly — which then fires the day the
    // recorded cost exceeds the price.
    if (reserveId) {
      const settleMeta = {
        kind: IMAGE_LEDGER_META_KIND,
        imageId: id,
        modelId: model.id,
        // Spend attribution (spend-categories.ts): a sessionId marks this as a
        // Studio image; characterId feeds drill-down labels. Omitted when absent
        // (same idiom as servedHost in chat-billing) — historical rows have
        // neither and categorize as plain "images".
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.characterLineageId ? { characterId: input.characterLineageId } : {}),
      };
      // Plan R4: this used to be a conditional SPREAD — a null `costMicroPerImage`
      // dropped the whole spend out of both margin legs silently, on the one
      // product with no published price feed. Now it is a stated choice, and the
      // catalog rejects a live model with no measured cost (image-catalog.ts), so
      // the "none" branch should be unreachable outside a dev fallback roster.
      const cogs: DebitCogs =
        model.costMicroPerImage != null
          ? { kind: "measured", baseCostMicro: model.costMicroPerImage }
          : { kind: "none", reason: `image model ${model.id} declares no costMicroPerImage` };
      await recordSettleInputs({
        userId,
        reserveId,
        actualCostMicro: model.priceMicroPerImage,
        cogs,
        meta: settleMeta,
      }).catch((e) => console.warn("[images] settle-anchor write failed (swallowed):", e));
      await settleTurn({
        userId,
        reserveId,
        actualCostMicro: model.priceMicroPerImage,
        cogs,
        meta: settleMeta,
      }).catch((e) => logUpstreamError("images.generate/settle", null, e));
    }

    // Mirror the render to the prompt platform — prompt in, image HASH out
    // (never bytes). Cost = the catalog's per-image COGS.
    traceGeneration({
      userId,
      task: "image_render",
      model: model.id,
      input: negative ? `${positive}\nNEGATIVE: ${negative}` : positive,
      output: hash,
      sessionId: input.sessionId,
      flowId,
      flowName,
      costMicro: model.costMicroPerImage ?? null,
      durationMs: Date.now() - started,
      metadata: {
        hash,
        imageId: id,
        provider: model.backend.provider,
        width: dims.width,
        height: dims.height,
        referenceImageId: reference?.id ?? null,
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
      costMicro: model.costMicroPerImage ?? null,
    };
  } catch (err) {
    // Provider failure / timeout / screen failure / storage failure: full
    // refund (the hold was never debited), no row for a provider failure, and
    // no orphaned bytes. Never leak upstream detail to the client.
    const timedOut = isTimeoutError(err);
    const durationMs = Date.now() - started;
    logUpstreamError("images.generate", timedOut ? "timeout" : null, err, {
      stage,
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
        stage,
        code: timedOut ? "timeout" : "failed",
        latency_ms: durationMs,
        reference: Boolean(reference),
        // Join keys — same trio as image_generated.
        character_id: input.characterLineageId,
        session_id: input.sessionId,
        flow: input.flowName,
      },
    });
    emitJobEvent(
      userId,
      "job_failed",
      {
        kind: "image",
        job_id: flowId,
        model: model.id,
        character_id: input.characterLineageId,
        session_id: input.sessionId,
        reason: timedOut ? "timeout" : "provider_error",
        code: stage,
        duration_ms: durationMs,
      },
      { pg: false },
    );
    // A provider/screen/storage failure may still have spent provider money —
    // mirror it as an ERROR trace so it's visible beside the successes.
    traceGeneration({
      userId,
      task: "image_render",
      model: model.id,
      input: input.prompt,
      output: null,
      sessionId: input.sessionId,
      flowId,
      flowName,
      durationMs,
      level: "ERROR",
      statusMessage: `${stage}: ${timedOut ? "timeout" : "failed"}`,
      metadata: { provider: model.backend.provider, stage, reference: Boolean(reference) },
    });
    if (hash) await deleteBlobIfUnreferenced(hash).catch(() => {});
    if (reserveId) await releaseReserve(userId, reserveId).catch(() => {});
    return {
      ok: false,
      code: "generation_failed",
      timedOut,
      // See the refusal branch: the "not charged" line is the UI's, in green.
      // A timeout is the one failure the user can act on (retry costs them
      // nothing, and a busy model often answers on the second try).
      message: timedOut
        ? "The image model took too long to answer. Try again in a moment."
        : "Something went wrong on our side.",
    };
  }
  } finally {
    releaseSlot();
  }
}
