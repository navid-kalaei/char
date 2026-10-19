// The studio turn pipeline — ONE derivation step (`deriveAssistant`) with two
// entry points: the HTTP route (`createStudioTurn`) and the zero-balance queue
// runner (queue.ts). Everything the LLM task sees is server-assembled here
// (history, strikes, style roster) — nothing client-forgeable — and everything
// it returns is persisted on the turn row; the client only ever gets the wire
// projection (no prompt, no model).

import { messageSnippet } from "@/lib/chat/chat-snippet";
import { randomUUID } from "crypto";
import {
  composeImagePrompt,
  renderVisualIdentity,
  visualIdentitySchema,
  type VisualIdentity,
  type VisualIdentityPatch,
} from "@/lib/images/visual-identity";
import { setSessionVisualOverride } from "@/lib/studio/sessions";
import type { CastMemberRow } from "@/lib/characters/creator-store";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { studioSession, studioTurn } from "@/db/schema/studio";
import { withChatTx } from "@/lib/chat/chat-locks";
import { getCharacterById, type Character } from "@/lib/characters/characters";
import { getMemberByLineage } from "@/lib/characters/creator-store";
import { getBalance } from "@/lib/billing/wallet";
import { readSettings } from "@/lib/settings/settings";
import { runTask } from "@/lib/prompts/task-executor";
import { studioTurnResultSchema, type StudioTurnResult } from "@/lib/prompts/tasks";
import { generateImage, type GenerateImageResult } from "@/lib/images/generate";
import { resolveImageModel } from "@/lib/images/image-catalog";
import { findUserImage, findUserImageById } from "@/lib/images/library";
import { newPublicId } from "@/lib/short-id";
import { pickStudioModel, tierPriceMicro, tierStyleLines, type StudioTier } from "@/lib/studio/models";
import {
  studioLockKey,
  toTurnRow,
  turnToWire,
  imageHashMap,
  fillingTurnIds,
  type StudioSessionRow,
  type StudioTurnRow,
} from "@/lib/studio/sessions";
import {
  imageIdListSchema,
  failureListSchema,
  type StudioAssistantBlob,
  type StudioFailureCode,
  type StudioTurnWire,
} from "@/lib/studio/studio-schema";
import { nowMs } from "@/lib/now";
import { imageTierUrls } from "@/lib/images/urls";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import { reportError } from "@/lib/report-error";

/** How many recent turns the assistant sees (formatted, then token-clamped by
 *  the executor anyway — this bounds the DB read, not the model input). */
const HISTORY_TURNS = 12;
/** Failure entries kept per turn — an abuse/noise cap, not a product limit. */
const MAX_FAILURES = 10;
/** First queue wake for a zero-balance turn; the runner re-checks balance and
 *  pushes out again, so ANY credit path (Stripe, crypto, admin) fires it within
 *  ~a poll interval even if no webhook kick ever lands. */
const QUEUE_FIRST_WAKE_MS = 60_000;
/** Auto-title cap — chat's deriveTitle rule (first message as prose, cut on a
 *  word by the shared `messageSnippet`). */
const TITLE_MAX = 60;
/** The template asks for exactly 2 chips; the server is what makes that true. */
const MAX_CHIPS = 2;
/** What the user reads when a trait change failed the record's floor (see the
 *  merge below): the model's own reply would claim the change happened. */
export const TRAIT_CHANGE_REJECTED_REPLY =
  "I'll keep her look as it is — that's not a change I can make here. Want to try a different direction?";

/** Low-balance aside threshold, in images left at the current tier price. */
export const LOW_BALANCE_IMAGES_LEFT = 2;

/**
 * The character sheet the studio assistant reasons about (audit ST2).
 *
 * Name + description alone left out the two fields that actually pin what the
 * character LOOKS like: the card's `identity` (age/pronouns — the same pair the
 * portrait's subject tag is derived from, creator-build.ts) and the build's
 * `look` line, which is the one-line appearance every portrait batch renders.
 * Both are absent on a hand-made or imported character, hence "when present".
 */
function characterSheet(character: Character | null, look: string | null): string {
  if (!character) return "Name: (unknown)";
  const identity = [character.identity?.age, character.identity?.pronouns]
    .map((v) => v?.trim())
    .filter((v) => !!v)
    .join(", ");
  return [
    `Name: ${character.name}`,
    ...(identity ? [`Identity: ${identity}`] : []),
    ...(look?.trim() ? [`Look: ${look.trim()}`] : []),
    "",
    "Description:",
    character.description,
  ]
    .join("\n")
    .slice(0, 50_000);
}

function deriveTitle(text: string): string {
  return messageSnippet(text, TITLE_MAX - 1);
}

/** Consecutive TRAILING content-declines — drives the two-strike rule. Derived
 *  from persisted turns, so a client cannot forge its way past it. */
export async function deriveStrikes(sessionId: string): Promise<number> {
  const recent = await db
    .select()
    .from(studioTurn)
    .where(eq(studioTurn.sessionId, sessionId))
    .orderBy(desc(studioTurn.seq))
    .limit(6);
  let strikes = 0;
  for (const raw of recent) {
    const t = toTurnRow(raw);
    if (t.status === "declined" && t.assistant?.decline === "content") strikes += 1;
    else break;
  }
  return strikes;
}

interface AssistantContext {
  session: StudioSessionRow;
  tier: StudioTier;
  imagesPerTurn: number;
  /** ↪ Reference: resolved to its stored prompt HERE (owner-scoped), so both
   *  entry points share one lookup; a since-deleted image degrades to "(none)". */
  /** The INTERNAL id of an owned image — both entry points have already
   *  resolved the client's ref by the time they build this. */
  referenceImageId?: string | null;
}

/** The task variable for a missing/dead reference — the template's sentinel. */
const NO_REFERENCE = "(none)";

/** The pinned look as the assistant reads it: one "key: value" line per trait
 *  (the effective record — pinned + this session's override), plus whether a
 *  reference portrait exists and which traits are overridden this session. */
function pinnedLookBlock(
  v: VisualIdentity,
  override: VisualIdentityPatch | null,
  referenceAvailable: boolean,
): string {
  return [
    // Only when there is one: a line reading "form: " would invite the
    // assistant to fill it, and most characters are ordinary humans.
    ...(v.form?.trim() ? [`form: ${v.form.trim()}`] : []),
    `apparent age: ${v.age_look}`,
    `hair: ${v.hair}`,
    `eyes: ${v.eyes}`,
    `skin: ${v.skin}`,
    `build: ${v.build}`,
    `marks: ${v.marks.length > 0 ? v.marks.join("; ") : "(none)"}`,
    `default outfit: ${v.outfit}`,
    `reference portrait: ${referenceAvailable ? "available" : "none"}`,
    ...(override ? [`session override active: ${Object.keys(override).join(", ")}`] : []),
  ].join("\n");
}

/** The canonical reference — the member's recorded avatar image — when it is
 *  still usable: owned, of this character, and STILL the current avatar (an
 *  editor upload that replaced the avatar breaks the hash match). Null degrades
 *  silently: a DEFAULT never fails a turn; only an explicit reference does. */
async function resolveCanonicalReference(
  userId: string,
  member: CastMemberRow | null,
  character: Character | null,
): Promise<{ id: string; hash: string; modelId: string } | null> {
  if (!member?.visual || !member.referenceImageId || !character?.avatarHash) return null;
  const img = await findUserImageById(userId, member.referenceImageId);
  if (!img || img.characterLineageId !== member.lineageId || img.hash !== character.avatarHash) return null;
  return { id: img.id, hash: img.hash, modelId: img.modelId };
}

/** Everything `deriveAssistant` computed for one turn — persisted verbatim. */
export interface DerivedTurn {
  status: "ready" | "declined" | "failed";
  assistant: StudioAssistantBlob;
  imagePrompt: string | null;
  modelId: string | null;
  orientation: string | null;
  imagesRequested: number;
  failure: StudioFailureCode | null;
  /** The reference this turn renders from: the user's explicit ↪ pick when
   *  there is one, else the canonical avatar when the default gate passes. */
  referenceImageId: string | null;
}

export type DeriveOutcome =
  | { ok: true; derived: DerivedTurn }
  | { ok: false; code: "rate_limited"; message: string; retryAfterSec?: number }
  | { ok: false; code: "tier_restricted"; message: string }
  | { ok: false; code: "insufficient_balance"; message: string };

/** Run the studio_turn task for `text` and shape the result. Does NOT persist —
 *  the two entry points insert/update differently. */
export async function deriveAssistant(
  userId: string,
  ctx: AssistantContext,
  text: string,
  turnId: string,
  /** Live raw task-output deltas (route streaming); absent on the queue runner. */
  onDelta?: (text: string) => void,
): Promise<DeriveOutcome> {
  const [character, member, history] = await Promise.all([
    getCharacterById(userId, ctx.session.characterLineageId),
    // The build behind this character, when it has one — for its look line (ST2).
    getMemberByLineage(userId, ctx.session.characterLineageId),
    formatHistory(ctx.session.id),
  ]);
  const explicitRef = ctx.referenceImageId ?? null;
  // Visual consistency (2026-09-06): a member with a pinned visual identity gets
  // its traits as the PINNED LOOK block (+ this session's override), and the
  // sheet drops the prose look line — the identity half of the prompt is
  // composed server-side below, never re-derived by the model.
  const pinned = member?.visual ?? null;
  const override = pinned ? ctx.session.visualOverride : null;
  const effective: VisualIdentity | null = pinned ? { ...pinned, ...(override ?? {}) } : null;
  const sheet = characterSheet(character, pinned ? null : member?.look ?? null);
  const [strikes, styles, refImage, canonical] = await Promise.all([
    deriveStrikes(ctx.session.id),
    tierStyleLines(ctx.tier),
    explicitRef ? findUserImageById(userId, explicitRef) : Promise.resolve(null),
    pinned ? resolveCanonicalReference(userId, member, character) : Promise.resolve(null),
  ]);

  const run = await runTask({
    userId,
    task: "studio_turn",
    variables: {
      message: text,
      history,
      character_sheet: sheet,
      strikes: String(strikes),
      styles: styles || "default — prose",
      reference: refImage ? refImage.prompt.slice(0, 4_000) : NO_REFERENCE,
      pinned_look: effective ? pinnedLookBlock(effective, override, canonical !== null) : NO_REFERENCE,
    },
    groupId: turnId,
    attempt: 1,
    sessionId: `studio:${ctx.session.id}`,
    // One flow trace per TURN: the assistant derivation here, and the image
    // renders + screens generated later (separate request, same turnId) all
    // nest under it — the turn reads as one tree in Langfuse.
    flowId: turnId,
    flowName: "studio_turn",
    onDelta,
  });

  if (!run.ok) {
    if (run.code === "rate_limited")
      return { ok: false, code: "rate_limited", message: run.message, retryAfterSec: run.retryAfterSec };
    if (run.code === "tier_restricted")
      return { ok: false, code: "tier_restricted", message: run.message };
    if (run.code === "insufficient_balance")
      return { ok: false, code: "insufficient_balance", message: run.message };
    // Task-level hard failure: the turn persists as failed ("nothing charged").
    return {
      ok: true,
      derived: {
        status: "failed",
        assistant: { reply: "", chips: [], decline: null, lowBalanceAside: false },
        imagePrompt: null,
        modelId: null,
        orientation: null,
        imagesRequested: 0,
        failure: "assistant_failed",
        referenceImageId: explicitRef,
      },
    };
  }

  let parsed: StudioTurnResult;
  try {
    parsed = studioTurnResultSchema.parse(JSON.parse(run.output));
  } catch (err) {
    // The output contract already validated this in the executor; a mismatch
    // here is a real bug worth an alert, not a silent failed turn.
    reportError("studio.turn/parse", err);
    return {
      ok: true,
      derived: {
        status: "failed",
        assistant: { reply: "", chips: [], decline: null, lowBalanceAside: false },
        imagePrompt: null,
        modelId: null,
        orientation: null,
        imagesRequested: 0,
        failure: "assistant_failed",
        referenceImageId: explicitRef,
      },
    };
  }

  const assistant: StudioAssistantBlob = {
    reply: parsed.reply,
    // The template asks for exactly 2 (empty when nothing fits) and the live
    // probe showed models drift to 3, so the server clamps EVERY path, not only
    // the two-strike decline it used to (audit ST4). Clamped rather than
    // schema-rejected: a third chip is not worth failing a paid turn over.
    chips: parsed.chips.slice(0, MAX_CHIPS),
    decline: parsed.decline,
    lowBalanceAside: false,
  };

  if (parsed.decline === "content") {
    return {
      ok: true,
      derived: {
        status: "declined",
        assistant,
        imagePrompt: null,
        modelId: null,
        orientation: null,
        imagesRequested: 0,
        failure: null,
        referenceImageId: explicitRef,
      },
    };
  }

  // A trait change is a SESSION override — the character record is never
  // written (owner rule: the Studio explores, it never edits). Applied even on a
  // non-generating turn: the user asked for it, the next image must show it.
  let visualForTurn = effective;
  let overrideActive = override !== null;
  if (parsed.traitChange && pinned && Object.keys(parsed.traitChange).length > 0) {
    const merged = visualIdentitySchema.safeParse({ ...pinned, ...(override ?? {}), ...parsed.traitChange });
    if (merged.success) {
      await setSessionVisualOverride(userId, ctx.session, { ...(override ?? {}), ...parsed.traitChange });
      visualForTurn = merged.data;
      overrideActive = true;
    } else {
      // The merge is where the adult floor on `age_look`/`form` bites (audit
      // ST-F1 — visualIdentitySchema). The patch is dropped, and the reply must
      // not claim a change that did not apply: the model wrote "done — she
      // looks fifteen now", and the record still says late twenties.
      assistant.reply = TRAIT_CHANGE_REJECTED_REPLY;
    }
  }

  if (!parsed.imagePrompt) {
    // Conversational turn (question back, "unclear", small talk): no generation.
    return {
      ok: true,
      derived: {
        status: "ready",
        assistant,
        imagePrompt: null,
        modelId: null,
        orientation: null,
        imagesRequested: 0,
        failure: null,
        referenceImageId: explicitRef,
      },
    };
  }

  // An explicit ↪ Reference renders on the REFERENCE'S OWN model, not the
  // tier's default — and it outranks the assistant's style hint, because
  // "continue from this image" is an identity constraint and a style is a
  // preference. Continuity across checkpoints is nil either way: img2img
  // carries no identity across them (the same rule the default gate below
  // states), and a replayed seed means nothing on another model. Whether that
  // model img2imgs or not is generate.ts §2.5's call: an img2img row seeds
  // from the bytes, a Venice row (`capabilities: []`) re-renders PROMPT-ONLY —
  // the assistant's prompt is already written from the reference's stored
  // prompt ({{reference}}), on the reference's dims and seed. Only a reference
  // whose own model is DISABLED falls through to the normal pick. Money is safe
  // by construction: `resolveImageModel` is enabled-only, so this row is inside
  // the set `tierPriceMicro` took its max over.
  const referenceModel = refImage ? await resolveImageModel(refImage.modelId) : null;
  const model = referenceModel ?? (await pickStudioModel(ctx.tier, parsed.style));
  if (!model) {
    // Tier has no enabled models — an operator/config problem, not the user's.
    reportError("studio.turn/no-tier-model", new Error(`no enabled models for tier ${ctx.tier}`));
    return {
      ok: true,
      derived: {
        status: "failed",
        assistant,
        imagePrompt: null,
        modelId: null,
        orientation: null,
        imagesRequested: 0,
        failure: "assistant_failed",
        referenceImageId: explicitRef,
      },
    };
  }

  // Identity first, in the PICKED model's own prompt family; the assistant's
  // prompt is the scene half. The outfit is the assistant's to vary per image.
  const imagePrompt = visualForTurn
    ? composeImagePrompt(
        renderVisualIdentity(visualForTurn, character?.identity?.pronouns ?? "", model.promptFormat, { outfit: false }),
        parsed.imagePrompt,
        model.promptFormat,
      )
    : parsed.imagePrompt;
  // Default img2img from the canonical avatar — unless the user attached their
  // own reference (wins), the assistant judged the shot can't be seeded from a
  // portrait, a session override is active (the avatar contradicts it), the
  // turn's model is not the reference's (img2img across checkpoints carries no
  // identity), the model can't img2img, or the shot isn't portrait-shaped.
  // ponytail: exact checkpoint match; add a catalog family key if same-family
  // img2img is ever wanted.
  const defaultReference =
    canonical !== null &&
    parsed.useReference &&
    !overrideActive &&
    canonical.modelId === model.id &&
    model.capabilities.includes("img2img") &&
    (parsed.orientation ?? "portrait") === "portrait";
  return {
    ok: true,
    derived: {
      status: "ready",
      assistant,
      imagePrompt,
      modelId: model.id,
      orientation: parsed.orientation,
      imagesRequested: ctx.imagesPerTurn,
      failure: null,
      referenceImageId: explicitRef ?? (defaultReference ? canonical.id : null),
    },
  };
}

async function formatHistory(sessionId: string): Promise<string> {
  const recent = await db
    .select()
    .from(studioTurn)
    .where(eq(studioTurn.sessionId, sessionId))
    .orderBy(desc(studioTurn.seq))
    .limit(HISTORY_TURNS);
  const lines: string[] = [];
  for (const raw of recent.reverse()) {
    const t = toTurnRow(raw);
    lines.push(`User: ${t.userText}`);
    if (t.assistant?.reply) lines.push(`Assistant: ${t.assistant.reply}`);
    // ST1 (audit §2.7): the prompt this turn actually rendered. Without it the
    // template's "when the user asks for a variation, keep everything they
    // didn't ask to change" is unanswerable — the assistant cannot see what it
    // made, so a variation re-derives the whole look from the character sheet
    // and silently drops the attributes the user never asked to change. Server-
    // assembled and never sent to the client, which sees no history at all.
    if (t.imagePrompt) lines.push(`  [rendered: ${t.imagePrompt}]`);
  }
  return lines.join("\n");
}

// ── the HTTP entry point ─────────────────────────────────────────────────────

export type CreateTurnResult =
  | { ok: true; turn: StudioTurnWire; queued: boolean }
  | {
      ok: false;
      code:
        | "tier_unavailable"
        | "rate_limited"
        | "tier_restricted"
        | "assistant_failed"
        | "reference_not_found";
      message: string;
      retryAfterSec?: number;
    };

export async function createStudioTurn(
  userId: string,
  session: StudioSessionRow,
  text: string,
  referenceImageRef?: string,
  /** Live raw task-output deltas (route streaming); persistence is unchanged. */
  onDelta?: (text: string) => void,
): Promise<CreateTurnResult> {
  const settings = await readSettings(userId);
  const tier = settings.studioQuality;
  const imagesPerTurn = settings.studioImagesPerTurn;

  const priceMicro = await tierPriceMicro(tier);
  if (priceMicro == null) {
    return { ok: false, code: "tier_unavailable", message: "Image generation is not available right now." };
  }

  // ↪ Reference: must be an image THIS user owns (refused excluded) OF THIS
  // session's character — the studio generates around ONE character, so a
  // same-user image of another character (or a persona-rooted image) is the
  // SAME 404 as foreign/refused/absent. Checked before anything persists, so
  // a probe learns nothing and a queued turn never starts dead.
  let reference: { id: string; hash: string; ref: string } | null = null;
  if (referenceImageRef) {
    const ref = await findUserImage(userId, referenceImageRef);
    if (!ref || ref.characterLineageId !== session.characterLineageId) {
      return { ok: false, code: "reference_not_found", message: "Reference image not found." };
    }
    reference = { id: ref.id, hash: ref.hash, ref: referenceImageRef };
  }
  // The wire map is keyed on the INTERNAL id and carries the humane ref, so
  // `turnToWire` can echo the reference by the same id the client sent.
  const refMap = reference
    ? new Map([[reference.id, { hash: reference.hash, ref: reference.ref }]])
    : new Map<string, { hash: string; ref: string }>();

  const turnId = randomUUID();
  const { availableMicro } = await getBalance(userId);

  // Zero-balance path: persist the prompt as a QUEUED turn — the task runs
  // post-credit (it cannot be metered on an empty wallet). Typing stays free.
  if (availableMicro < priceMicro) {
    const row = await insertTurn(userId, session, turnId, text, {
      status: "queued",
      assistant: null,
      imagePrompt: null,
      modelId: null,
      orientation: null,
      referenceImageId: reference?.id ?? null,
      imagesRequested: imagesPerTurn,
      failure: null,
      nextAttemptAt: nowMs() + QUEUE_FIRST_WAKE_MS,
    });
    emitJobEvent(userId, "job_enqueued", {
      kind: "studio_turn",
      job_id: turnId,
      session_id: session.id,
      character_id: session.characterLineageId,
      reason: "zero_balance",
    });
    return { ok: true, turn: turnToWire(row, refMap), queued: true };
  }

  // Never request more images than THIS turn can actually afford — a $0-
  // balance user funded by exactly a 1-image grant (studio-free-grant.ts)
  // must not have request #2+ silently 402 with no failure recorded (the
  // per-turn precheck above only proves ONE image is affordable, not
  // `imagesPerTurn` of them). By this point availableMicro >= priceMicro is
  // already established, so the floor is always >= 1.
  const affordableImages = Math.max(1, Math.floor(availableMicro / priceMicro));
  const clampedImagesPerTurn = Math.min(imagesPerTurn, affordableImages);

  const outcome = await deriveAssistant(
    userId,
    { session, tier, imagesPerTurn: clampedImagesPerTurn, referenceImageId: reference?.id ?? null },
    text,
    turnId,
    onDelta,
  );
  if (!outcome.ok) {
    // A mid-flight balance race still queues rather than erroring the send.
    if (outcome.code === "insufficient_balance") {
      const row = await insertTurn(userId, session, turnId, text, {
        status: "queued",
        assistant: null,
        imagePrompt: null,
        modelId: null,
        orientation: null,
        referenceImageId: reference?.id ?? null,
        imagesRequested: imagesPerTurn,
        failure: null,
        nextAttemptAt: nowMs() + QUEUE_FIRST_WAKE_MS,
      });
      emitJobEvent(userId, "job_enqueued", {
        kind: "studio_turn",
        job_id: turnId,
        session_id: session.id,
        character_id: session.characterLineageId,
        reason: "zero_balance",
      });
      return { ok: true, turn: turnToWire(row, refMap), queued: true };
    }
    // rate_limited / tier_restricted: nothing persisted — the client keeps the
    // draft in the composer and surfaces the message.
    return outcome;
  }

  // One-time low-balance aside: stamped server-side (fixed client copy renders
  // it) when this turn's spend leaves ≤ LOW_BALANCE_IMAGES_LEFT images.
  const derived = outcome.derived;
  let lowBalanceAside = false;
  if (
    derived.status === "ready" &&
    derived.imagesRequested > 0 &&
    session.lowBalanceWarnedAt == null
  ) {
    const afterTurn = availableMicro - derived.imagesRequested * priceMicro;
    lowBalanceAside = afterTurn < LOW_BALANCE_IMAGES_LEFT * priceMicro;
  }

  // The canonical default (no ↪ pick) rides the wire like an explicit one —
  // the user sees what seeded the image.
  if (derived.referenceImageId && !refMap.has(derived.referenceImageId)) {
    for (const [id, v] of await imageHashMap(userId, [derived.referenceImageId])) refMap.set(id, v);
  }
  const row = await insertTurn(userId, session, turnId, text, {
    ...derived,
    assistant: { ...derived.assistant, lowBalanceAside },
    nextAttemptAt: null,
  });
  if (lowBalanceAside) {
    await db
      .update(studioSession)
      .set({ lowBalanceWarnedAt: nowMs() })
      .where(and(eq(studioSession.userId, userId), eq(studioSession.id, session.id)));
  }
  return { ok: true, turn: turnToWire(row, refMap), queued: false };
}

interface InsertShape {
  status: "queued" | "ready" | "declined" | "failed";
  assistant: StudioAssistantBlob | null;
  imagePrompt: string | null;
  modelId: string | null;
  orientation: string | null;
  referenceImageId: string | null;
  imagesRequested: number;
  failure: StudioFailureCode | null;
  nextAttemptAt: number | null;
}

async function insertTurn(
  userId: string,
  session: StudioSessionRow,
  turnId: string,
  text: string,
  shape: InsertShape,
): Promise<StudioTurnRow> {
  const now = nowMs();
  return withChatTx(studioLockKey(userId, session.id), async (tx) => {
    const maxSeq = await tx
      .select({ m: sql<number>`coalesce(max(seq), 0)::int` })
      .from(studioTurn)
      .where(eq(studioTurn.sessionId, session.id));
    const seq = (maxSeq[0]?.m ?? 0) + 1;
    const raw = {
      id: turnId,
      shortId: newPublicId(),
      sessionId: session.id,
      userId,
      seq,
      userText: text,
      status: shape.status,
      assistant: shape.assistant,
      imagePrompt: shape.imagePrompt,
      modelId: shape.modelId,
      orientation: shape.orientation,
      referenceImageId: shape.referenceImageId,
      imagesRequested: shape.imagesRequested,
      imageIds: [] as string[],
      failures: shape.failure ? [{ code: shape.failure, at: now }] : [],
      attempts: 0,
      nextAttemptAt: shape.nextAttemptAt,
      leasedUntil: null,
      createdAt: now,
    };
    await tx.insert(studioTurn).values(raw);
    // Auto-title on the first turn; a manual rename (titleLocked) wins forever.
    await tx
      .update(studioSession)
      .set({
        updatedAt: now,
        ...(seq === 1 && !session.titleLocked && !session.title
          ? { title: deriveTitle(text) }
          : {}),
      })
      .where(and(eq(studioSession.userId, userId), eq(studioSession.id, session.id)));
    return toTurnRow(raw);
  });
}

// ── the per-image entry point ────────────────────────────────────────────────

export type TurnImageResult =
  | { ok: true; image: { id: string; url: string }; imageCount: number }
  | { ok: false; code: "turn_not_found" | "turn_not_ready"; message: string }
  | Extract<GenerateImageResult, { ok: false }>;

/** Generate ONE image for a ready turn, using the PERSISTED prompt/model —
 *  the client sends nothing but the turn id. Called in parallel by the client
 *  (N requests per turn) and sequentially by the queue runner. */
/** `turnRef` is the turn's humane SHORT ref (§10 A2) — the only id the client
 *  has. userId-scoped, so a foreign ref is the same `turn_not_found` as an
 *  unknown one (A10). */
export async function generateStudioTurnImage(
  userId: string,
  turnRef: string,
  opts: { durable?: boolean } = {},
): Promise<TurnImageResult> {
  const rows = await db
    .select({ turn: studioTurn, session: studioSession })
    .from(studioTurn)
    .innerJoin(studioSession, eq(studioSession.id, studioTurn.sessionId))
    .where(and(eq(studioTurn.userId, userId), eq(studioTurn.shortId, turnRef)))
    .limit(1);
  const hit = rows[0];
  if (!hit) return { ok: false, code: "turn_not_found", message: "Turn not found." };
  const turn = toTurnRow(hit.turn);
  if (turn.status !== "ready" || !turn.imagePrompt || !turn.modelId) {
    return { ok: false, code: "turn_not_ready", message: "This turn has no pending generation." };
  }
  // Soft over-count gate: the honest client stops at imagesRequested; a racing
  // N+1th request may slip past this read, but each image is individually
  // reserved+settled against the caller's own wallet, and the append below
  // never drops a paid image — so the invariant that matters (never charge for
  // an undelivered image, never deliver an uncharged one) holds regardless.
  if (turn.imageIds.length >= turn.imagesRequested) {
    return { ok: false, code: "turn_not_ready", message: "This turn is complete." };
  }

  const result = await generateImage(userId, {
    modelId: turn.modelId,
    characterLineageId: hit.session.characterLineageId,
    sessionId: `studio:${hit.session.id}`,
    flowId: turn.id,
    flowName: "studio_turn",
    prompt: turn.imagePrompt,
    // What the user asked for in this turn — the only prompt they are shown
    // back; `imagePrompt` stays server-only (VT-100).
    userPrompt: turn.userText,
    ...(turn.orientation ? { orientation: turn.orientation } : {}),
    // ↪ Reference: re-resolved (ownership + liveness) inside generateImage —
    // a since-deleted image fails as generation_failed, charging nothing.
    // `variant` = this image's index in the turn, so a prompt-only reference's
    // replayed seed differs per image instead of delivering N identical ones.
    ...(turn.referenceImageId ? { referenceImageId: turn.referenceImageId, variant: turn.imageIds.length } : {}),
    // The interactive POST goes durable (a late delivery is attached to the
    // turn by the sweeper); the queue runner keeps refund + retry.
    ...(opts.durable ? { durable: { origin: "studio_turn" as const, originRef: turn.id } } : {}),
  });

  if (!result.ok) {
    // ST-F3: a mid-loop 402 is a short delivery too — record it, so BOTH
    // callers (the client loop and the queue runner) leave a failure entry the
    // thread renders, instead of a turn that quietly stops at 1 of 4.
    if (
      result.code === "generation_failed" ||
      result.code === "screen_refused" ||
      result.code === "insufficient_balance"
    ) {
      await recordTurnFailure(userId, turn, result.code);
    }
    return result;
  }

  const imageCount = await appendTurnImage(userId, turn.id, turn.sessionId, result.id);

  // The wire carries the humane ref; `image_ids` above stored the internal id.
  return { ok: true, image: { id: result.ref, ...imageTierUrls(result.hash) }, imageCount };
}

/** Append a delivered image to the turn under the session lock; returns the
 *  new count. The ONE write path for `image_ids`, shared by the in-request
 *  delivery above and the late (render-task sweeper) delivery below. */
async function appendTurnImage(userId: string, turnId: string, sessionId: string, imageId: string): Promise<number> {
  return withChatTx(studioLockKey(userId, sessionId), async (tx) => {
    const fresh = await tx
      .select({ imageIds: studioTurn.imageIds })
      .from(studioTurn)
      .where(and(eq(studioTurn.userId, userId), eq(studioTurn.id, turnId)))
      .limit(1);
    const current = imageIdListSchema.parse(fresh[0]?.imageIds ?? []);
    if (current.includes(imageId)) return current.length; // re-swept task (audit S3)
    const next = [...current, imageId];
    await tx
      .update(studioTurn)
      .set({ imageIds: next })
      .where(and(eq(studioTurn.userId, userId), eq(studioTurn.id, turnId)));
    await tx
      .update(studioSession)
      .set({ updatedAt: nowMs() })
      .where(and(eq(studioSession.userId, userId), eq(studioSession.id, sessionId)));
    return next.length;
  });
}

/** A render task that went `pending` inside the studio's image POST and was
 *  delivered later by the sweeper (images/render-tasks.ts): attach the image
 *  to its turn exactly as the in-request path would have. userId-scoped —
 *  a turn that is gone (or foreign) is a no-op, never a throw. */
export async function attachDeliveredStudioImage(userId: string, turnId: string, imageId: string): Promise<void> {
  const rows = await db
    .select({ sessionId: studioTurn.sessionId })
    .from(studioTurn)
    .where(and(eq(studioTurn.userId, userId), eq(studioTurn.id, turnId)))
    .limit(1);
  const sessionId = rows[0]?.sessionId;
  if (!sessionId) return;
  await appendTurnImage(userId, turnId, sessionId, imageId);
}

export async function recordTurnFailure(
  userId: string,
  turn: StudioTurnRow,
  code: StudioFailureCode,
  status?: "failed",
): Promise<void> {
  await withChatTx(studioLockKey(userId, turn.sessionId), async (tx) => {
    const fresh = await tx
      .select({ failures: studioTurn.failures })
      .from(studioTurn)
      .where(and(eq(studioTurn.userId, userId), eq(studioTurn.id, turn.id)))
      .limit(1);
    const current = failureListSchema.parse(fresh[0]?.failures ?? []);
    const next = [...current, { code, at: nowMs() }].slice(-MAX_FAILURES);
    await tx
      .update(studioTurn)
      .set({ failures: next, ...(status ? { status } : {}) })
      .where(and(eq(studioTurn.userId, userId), eq(studioTurn.id, turn.id)));
  });
}

/** Refresh a wire turn (the client's polling read after image POSTs). */
export async function turnWireById(
  userId: string,
  turnId: string,
): Promise<StudioTurnWire | null> {
  const rows = await db
    .select()
    .from(studioTurn)
    .where(and(eq(studioTurn.userId, userId), eq(studioTurn.id, turnId)))
    .limit(1);
  const raw = rows[0];
  if (!raw) return null;
  const turn = toTurnRow(raw);
  const ids = turn.referenceImageId ? [...turn.imageIds, turn.referenceImageId] : turn.imageIds;
  const live = await fillingTurnIds(userId, [turn]);
  return turnToWire(turn, await imageHashMap(userId, ids), live.has(turn.id));
}
