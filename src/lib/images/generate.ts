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
//   5. generate (provider, 90 s) — CHAR_FAKE_IMAGE fakes only the provider HTTP;
//                                   a DURABLE caller gets `pending` at the deadline
//                                   (render-tasks.ts finishes the job later).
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

import { randomInt, randomUUID } from "crypto";
import { disabledEnv, numEnv } from "@/lib/env-flags";
import { getLineage } from "@/lib/characters/character-store";
import { getPersonaById } from "@/lib/personas/personas";
import { resolveImageModel, imageCredentialKey, IMAGE_RESERVE_MODEL_PREFIX } from "@/lib/images/image-catalog";
import { checkRateLimit, rateHitsToday } from "@/lib/rate-limit";
import { DAY_WINDOW_SEC } from "@/lib/billing/timing";
import { reserveForTurn } from "@/lib/billing/wallet";
// The provider-agnostic seam. `generate.ts` must never name a provider — adding
// one is a catalog id + a `providers/*` module + a case in renderImage's switch.
import {
  renderImage,
  IMG2IMG_STRENGTH,
  SEED_MAX,
  RenderPendingError,
  type ImageRenderRequest,
  type RenderTaskHooks,
} from "@/lib/images/render";
import { providerUnavailable } from "@/lib/images/failure-watch";
import { deliverRenderedImage, recordRenderFailure, type DeliveryContext, type RenderStage } from "@/lib/images/deliver";
import {
  closeRenderTask,
  insertRenderTask,
  markRenderTaskPending,
  RENDER_TASK_RETENTION_MS,
} from "@/lib/images/render-tasks";
import type { ImageRenderTaskOrigin } from "@/db/schema/images";
import { acquireImageSlot, BUSY_RETRY_AFTER_SEC } from "@/lib/images/concurrency";
import { reportError } from "@/lib/report-error";
import { getBlob, MASTER_CONTENT_TYPE } from "@/lib/images/blobs";
import { imageMimeOf } from "@/lib/images/mime";
import { findUserImageById } from "@/lib/images/library";
import { generatedImageParamsSchema } from "@/lib/images/store";
import { getCharacterById } from "@/lib/characters/characters";
import { getMemberByLineage } from "@/lib/characters/creator-store";
import {
  composeImagePrompt,
  renderVisualIdentity,
  subjectAnchor,
  type PromptFormat,
} from "@/lib/images/visual-identity";
import { assertNever } from "@/lib/utils";
// Type-only (erased): the ONE orientation union lives in the pure studio schema.
import type { StudioOrientation } from "@/lib/studio/studio-schema";

// Per-user brake on the generate button (spec §5: seed 5/min — a knob, not a
// constant). Same bucket machinery as every other limited action.
//
// Retuned 5 → 20 on 2026-09-17. The minute window is an ABUSE brake, and at 5 it
// was mistuned into a latency bug: one "↻ 2 more" tap is TWO renders, so a user
// got 2.5 taps a minute, and the third tap parked the portrait batch behind the
// rest of the minute — measured 70–92 s wall clock on a batch whose actual
// render took 8.2 s (creator_portrait_batch, attempts=2). 20 is ten "+2" taps a
// minute: past anyone comparing portraits by hand, nowhere near a script. The
// real spend brakes are unchanged and are what bound the money — the wallet
// reserve (step 4, full price held before the provider is called), PER_DAY, and
// the global concurrency cap (concurrency.ts).
//
// Read PER CALL, like the kill switch below and unlike the refusal-strike cap:
// the tap bucket is the one knob a suite needs to move mid-process (tripping it
// for real is the only way to test the parked path without spending money).
const perMin = () => numEnv(process.env.CHAR_IMAGE_RATE_PER_MIN, 20);
const perDay = () => numEnv(process.env.CHAR_IMAGE_RATE_PER_DAY, 200);
/** Audit CH-M2: `screen_refused` renders per user per day before image
 *  generation pauses for the account. A refusal is refunded in full and costs
 *  the platform a render + a screen, so without this a probe of the blocked
 *  axis is free and bounded only by PER_DAY. Applies to platform-paid renders
 *  too (the account is what is paused). <= 0 disables. */
const REFUSAL_STRIKES_PER_DAY = numEnv(process.env.CHAR_IMAGE_REFUSAL_STRIKES, 5);

/** HTTP status per error code — ONE map for every route that fronts
 *  `generateImage` (`POST /api/images`, the one-click card portrait). */
export const GENERATE_ERROR_STATUS: Record<GenerateImageErrorCode, number> = {
  feature_disabled: 403,
  subject_not_found: 404,
  model_unavailable: 503,
  rate_limited: 429,
  busy: 503,
  insufficient_balance: 402,
  generation_failed: 502,
  screen_refused: 422,
  // The job outlived the request (novita-outage §6.2): the client polls
  // GET /api/images/tasks/[ref] — see ImageTaskResponseSchema.
  pending: 202,
};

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
  | "screen_refused"
  // The provider missed the request's deadline but the job is durable: the
  // hold is KEPT, the render-task sweeper finishes it (or releases the hold),
  // and `taskRef` is what the client polls. Only `durable` callers see it.
  | "pending";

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
      /** The render's ALL-IN COGS: the catalog's measured per-image render cost
       *  plus what the screen call actually cost (null when the render cost is
       *  unmeasured). Server-internal — the route never serializes it. A
       *  platform-paid caller sums it into ITS settle's `baseCostMicro` so the
       *  spend stays visible to margin analytics despite having no ledger row
       *  of its own. */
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
      /** `pending` only: the humane ref of the image_render_task to poll. */
      taskRef?: string;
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
  /** The FINAL user-approved prompt (post-wand). Stored verbatim on the row —
   *  after the anchor when `rawPrompt` is set. */
  prompt: string;
  /**
   * The prompt is HUMAN-TYPED (the `images` origin: chat image mode + the
   * avatar modal), so the seam prepends the subject anchor — the pinned visual
   * identity when the character has one (audit CH-A2), else the count/gender/
   * adult opening (CH-A1) — and it cannot be deleted from the textarea. Studio
   * and creator compose their identity half themselves and leave this unset.
   * SERVER-INTERNAL: set by the route, never parsed from a body.
   */
  rawPrompt?: boolean;
  /**
   * The words the USER typed, stored beside `prompt` and the only prompt the
   * owner is ever shown or offered to reuse (VT-100). `prompt` is what the
   * renderer gets — anchored, or the studio's server-only composition — and
   * stays server-side. Set by the callers that have user words (the images
   * route, a studio turn); left unset by a render written for the user (the
   * card portrait), whose prompt never crosses to the client. SERVER-INTERNAL.
   */
  userPrompt?: string;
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
  /** Which of a turn's N images this is (0-based). A PROMPT-ONLY reference
   *  (the picked model can't img2img) reuses the reference's recorded seed so
   *  the re-render keeps its composition; without an offset the N images of
   *  one turn would be pixel-identical. SERVER-INTERNAL (set by the studio). */
  variant?: number;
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
  /**
   * Opt into the DURABLE path (novita-outage §6.2): the provider's job id is
   * persisted the moment it exists, and a missed deadline returns `pending`
   * (hold kept, sweeper delivers) instead of a refund. Interactive routes set
   * it; detached runners keep the refund + retry shape. SERVER-INTERNAL.
   */
  durable?: { origin: ImageRenderTaskOrigin; originRef?: string };
  /** Chat image mode: the OWNED chat (resolved by the route, userId-scoped)
   *  and the message index the result card sits under — persisted on the row
   *  so the chat page can rebuild the card after a reload (0096). */
  chatId?: string;
  anchorIndex?: number;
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

/** The orientation a rendered image HAS — to re-request its shape from a
 *  model's own dims (the inverse of `renderDims`). */
function orientationOf(d: { width: number; height: number }): StudioOrientation {
  return d.width === d.height ? "square" : d.width > d.height ? "landscape" : "portrait";
}

/** Identity first, the user's text second (CH-A1/CH-A2). A character with a
 *  pinned visual renders the same identity block the studio and the first
 *  portrait use; any other subject gets the format-aware anchor. Both loads
 *  are userId-scoped; a subject that resolves to nothing (already rejected by
 *  step 1) degrades to the genderless anchor rather than failing. */
async function anchorRawPrompt(userId: string, input: GenerateImageInput, format: PromptFormat): Promise<string> {
  const lineageId = input.characterLineageId;
  if (!lineageId) return composeImagePrompt(subjectAnchor("", format), input.prompt, format);
  const [character, member] = await Promise.all([getCharacterById(userId, lineageId), getMemberByLineage(userId, lineageId)]);
  const pronouns = character?.identity?.pronouns ?? "";
  const identity = member?.visual
    ? renderVisualIdentity(member.visual, pronouns, format, { outfit: false })
    : subjectAnchor(pronouns, format);
  return composeImagePrompt(identity, input.prompt, format);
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
  // 2.1. Provider breaker (failure-watch.ts). BEFORE the reference, the rate
  // bucket, the slot and the reserve: a provider that just failed N renders in
  // a row gets an instant honest answer, not a 90 s spinner + refund churn.
  if (providerUnavailable(model.backend.provider)) {
    return {
      ok: false,
      code: "model_unavailable",
      message: "Image generation is temporarily unavailable. Try again in a few minutes.",
    };
  }

  // 2.2. Subject anchor for a human-typed prompt (CH-A1/CH-A2) — in the PICKED
  // model's prompt family, so it needs the catalog row; before any hold.
  // ponytail: no default img2img from the canonical avatar here — this path
  // has no `useReference` judgement (the studio's LLM says when a scene shot
  // can't be seeded from a portrait), and a 0.65-strength portrait seed would
  // fight every "visualize this moment" scene prompt. Add a client flag when
  // the avatar modal wants it.
  const prompt = input.rawPrompt ? await anchorRawPrompt(userId, input, model.promptFormat) : input.prompt;

  // 2.5. Reference resolve (studio ↪ Reference, img2img). BEFORE the rate
  // limit / slot / reserve: a dead reference must cost nothing — no token, no
  // hold, refund-by-construction. Foreign, refused, and absent are the same
  // miss (isolation rule 6); the id may legitimately be deleted between
  // queueing and generating (image_ids carry no FK by design), so this is a
  // clean generation_failed, never a 500. Bytes are loaded LATE (inside the
  // try) so a missing blob refunds through the normal release path.
  // Two modes, decided by the PICKED model's capability: `init` (img2img, the
  // reference's bytes ride as the init image) or PROMPT-ONLY — every `venice`
  // row, which the catalog refine forces to `capabilities: []`. Prompt-only is
  // the bypass for a host with no img2img: the studio assistant already writes
  // its prompt FROM the reference's stored prompt ({{reference}} in the
  // studio_turn task), so the render reuses the reference's shape and recorded
  // SEED (+ `variant`) and the same checkpoint reproduces the composition from
  // noise. Before 2026-10-11 this was an honest refusal, which — with Venice
  // primary since 2026-09-11 — made every ↪ tap on a studio image fail.
  let reference:
    | { id: string; hash: string; dims: { width: number; height: number } | null; seed: number | null; init: boolean }
    | null = null;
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
    // A legacy `-1` seed (provider-random, never read back) is no seed at all.
    const params = generatedImageParamsSchema.safeParse(ref.params);
    reference = {
      id: ref.id,
      hash: ref.hash,
      dims: params.success ? { width: params.data.width, height: params.data.height } : null,
      seed: params.success && params.data.seed >= 0 ? params.data.seed : null,
      init: model.capabilities.includes("img2img"),
    };
  }

  // 2.7. Refusal strikes (CH-M2) — read-only; the hit is recorded where the
  // refusal happens (deliver.ts). Before the tap bucket so a paused account
  // does not also burn its per-day allowance finding out.
  if (REFUSAL_STRIKES_PER_DAY > 0 && (await rateHitsToday("image_refusal", userId)) >= REFUSAL_STRIKES_PER_DAY) {
    return {
      ok: false,
      code: "rate_limited",
      message: "Too many generations were blocked by the content check today — image generation is paused for this account until tomorrow.",
      retryAfterSec: DAY_WINDOW_SEC,
    };
  }

  // 3. Rate limit — skipped for a platform-paid render (one per build, gated
  // by the build's own money machinery; the bucket is the brake on USER taps).
  if (!input.platformPaid) {
    const rate = await checkRateLimit({
      bucket: "image_generate",
      subject: userId,
      perMin: perMin(),
      perDay: perDay(),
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
  // WHICH step failed. One catch covers provider / storage / screen / DB, and a
  // single generic message over four unrelated failures is unactionable for the
  // user AND for whoever reads the alert — the stage is what separates "the
  // image model is down" from "R2 is down" from "the screen model times out".
  const track: { stage: RenderStage; hash: string | null } = { stage: "generate", hash: null };
  // The delivery context is built once the render inputs are known; a failure
  // before that point (a missing reference blob) still needs one for the
  // bookkeeping, so it is hoisted and filled in as soon as possible.
  let ctx: DeliveryContext | null = null;
  const task: { row: { id: string; shortId: string } | null } = { row: null };
  // Flow nesting: inside a bigger flow (studio turn / build) join it; standalone,
  // mint one so render + screen still render as one "image_generation" tree.
  const flowId = input.flowId ?? randomUUID();
  const flowName = input.flowId != null ? input.flowName : "image_generation";
  // The seed is MINTED here, never left to the provider: a `-1` row has no seed
  // to replay (Runpod minted one and never told us; Venice picked its own), and
  // a prompt-only reference lives on replaying the reference's. Same-seed
  // renders within one turn differ by `variant`, wrapped at the shared ceiling.
  const seed =
    input.seed ??
    (reference && !reference.init && reference.seed !== null
      ? (reference.seed + (input.variant ?? 0)) % (SEED_MAX + 1)
      : randomInt(0, SEED_MAX + 1));
  try {
    // 5. Generate. Quality prefix + default negatives are CATALOG fields applied
    // here, server-side — never part of (or visible in) the user's prompt.
    const positive = [model.qualityPrefix, prompt].filter(Boolean).join(", ");
    const negative = [model.negativeDefault, input.negative].filter(Boolean).join(", ");
    // img2img: the output follows the init image, so the reference's recorded
    // dims ARE the request. Prompt-only: the recorded dims are the provider's
    // OUTPUT — lustify-v8 returns 1.5× what it was asked (832×1216 → 1248×1824,
    // image-provider-options.md) and 400s when asked for THAT — so re-request
    // the model's own dims in the reference's orientation: the same request the
    // original render made, which is what a replayed seed needs anyway.
    const dims =
      reference?.init && reference.dims
        ? reference.dims
        : renderDims(model.backend.params, reference?.dims ? orientationOf(reference.dims) : input.orientation);
    const apiKey = await imageCredentialKey(model);
    let init: ImageRenderRequest["init"];
    if (reference?.init) {
      const refBytes = await getBlob(reference.hash);
      if (!refBytes) throw new Error(`reference blob missing: ${reference.hash}`);
      // The strength rides ON the request, so the number the provider sends is
      // the number the provenance row below records — one value, not two.
      init = {
        imageBase64: Buffer.from(refBytes).toString("base64"),
        mime: imageMimeOf(refBytes) ?? MASTER_CONTENT_TYPE,
        strength: IMG2IMG_STRENGTH,
      };
    }
    const request: ImageRenderRequest = {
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
    };
    ctx = {
      userId,
      model,
      characterLineageId: input.characterLineageId ?? null,
      personaId: input.personaId ?? null,
      prompt,
      userPrompt: input.userPrompt?.trim() || null,
      negative: input.negative?.trim() ? input.negative : null,
      positive,
      negativeComposed: negative,
      // The row stores the user's FINAL prompt (no quality prefix) and the
      // exact upstream params — provenance: which owned image seeded this
      // render, at what denoise.
      params: {
        checkpoint: model.backend.checkpoint,
        ...model.backend.params,
        ...dims,
        seed,
        // `strength` only when the bytes were the init image; its absence
        // beside `referenceImageId` reads "prompt-only reference".
        ...(reference ? { referenceImageId: reference.id, ...(reference.init ? { strength: IMG2IMG_STRENGTH } : {}) } : {}),
      },
      reserveId,
      sessionId: input.sessionId,
      flowId,
      flowName,
      startedAt: started,
      chatId: input.chatId ?? null,
      anchorIndex: input.anchorIndex ?? null,
    };
    const durableCtx = ctx;
    const hooks: RenderTaskHooks | undefined = input.durable
      ? {
          // The job outlives this request by design, so it is capped by how long
          // the sweeper will keep collecting it — not by our own wall clock.
          jobBudgetMs: RENDER_TASK_RETENTION_MS,
          onSubmitted: async (taskId) => {
            task.row = await insertRenderTask(
              {
                userId,
                modelId: model.id,
                reserveId,
                characterLineageId: durableCtx.characterLineageId,
                personaId: durableCtx.personaId,
                origin: input.durable?.origin ?? "images",
                originRef: input.durable?.originRef ?? null,
                sessionId: input.sessionId,
                flowId,
                flowName,
                prompt: durableCtx.prompt,
                userPrompt: durableCtx.userPrompt,
                negative: durableCtx.negative,
                params: durableCtx.params,
                startedAt: started,
                chatId: durableCtx.chatId ?? null,
                anchorIndex: durableCtx.anchorIndex ?? null,
              },
              {
                provider: model.backend.provider,
                endpointId: model.backend.provider === "runpod" ? model.backend.endpointId : "",
                taskId,
              },
            );
          },
        }
      : undefined;

    let bytes: Uint8Array;
    try {
      bytes = await renderImage(model.backend, apiKey, request, input.timeoutMs, hooks);
    } catch (err) {
      if (err instanceof RenderPendingError && task.row) {
        // The job outlives the request: KEEP the hold (settle still works on an
        // expired reserve), hand the row to the sweeper, tell the client to poll.
        await markRenderTaskPending(task.row.id);
        return {
          ok: false,
          code: "pending",
          message: "Still rendering — it will appear in a moment.",
          taskRef: task.row.shortId,
        };
      }
      throw err;
    }

    // 6–9. store → screen → record → settle (deliver.ts — the same tail the
    // sweeper runs for a late delivery).
    const result = await deliverRenderedImage(ctx, bytes, track, task.row?.id ?? null);
    if (task.row) {
      // A lost close is no longer a duplicate (the record step wrote image_id;
      // the sweeper only finishes such a row) — but it is still a defect worth
      // seeing (audit S3), so it is reported rather than swallowed.
      const taskId = task.row.id;
      await closeRenderTask(taskId, result.ok ? "delivered" : "failed", result.ok ? result.id : null).catch((err: unknown) =>
        reportError("images.generate/close-task", err, { taskId }),
      );
    }
    return result;
  } catch (err) {
    // Provider failure / timeout / screen failure / storage failure: full
    // refund (the hold was never debited), no row for a provider failure, and
    // no orphaned bytes. Never leak upstream detail to the client.
    const failure = await recordRenderFailure(
      ctx ?? {
        userId,
        model,
        characterLineageId: input.characterLineageId ?? null,
        personaId: input.personaId ?? null,
        prompt,
        userPrompt: input.userPrompt?.trim() || null,
        negative: input.negative?.trim() ? input.negative : null,
        positive: prompt,
        negativeComposed: input.negative ?? "",
        params: {
          checkpoint: model.backend.checkpoint,
          ...model.backend.params,
          seed,
          ...(reference ? { referenceImageId: reference.id } : {}),
        },
        reserveId,
        sessionId: input.sessionId,
        flowId,
        flowName,
        startedAt: started,
      },
      err,
      track,
    );
    if (task.row) {
      const taskId = task.row.id;
      await closeRenderTask(taskId, "failed", null).catch((err: unknown) => reportError("images.generate/close-task", err, { taskId }));
    }
    return failure;
  }
  } finally {
    releaseSlot();
  }
}
