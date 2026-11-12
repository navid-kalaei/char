// GET /api/images — the viewer's OWN generated images (community slice 2c).
// Powers the character library strip and the inline modal's pick-from-existing
// grid. Identity comes from the session only; `lib/images/library.ts` scopes
// every row by it, so an unowned subject id yields an empty list rather than
// another user's images.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { listUserImages } from "@/lib/images/library";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { resolvePersonaRef } from "@/lib/personas/personas";
import { resolveChatRef } from "@/lib/chat/chats";
import { isPrivateChat, privateChatResponse } from "@/lib/chat/private-chat";
import { readJsonBody } from "@/lib/validation";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import { imageTierUrls } from "@/lib/images/urls";
import {
  generateImage,
  type GenerateImageErrorCode, GENERATE_ERROR_STATUS } from "@/lib/images/generate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * ALL of the viewer's images.
 *
 * The exactly-one-of `characterLineageId | personaId | scope=all` discriminator
 * is gone (§10 A4 / S9): a collection scoped to exactly one parent nests under
 * that parent, so the per-subject lists are `GET /api/characters/[id]/images`
 * and `GET /api/personas/[id]/images`, and a bare GET here means "everything of
 * mine" — the §10.2 profile-avatar picker's scope.
 *
 * Nothing is lost by defaulting to all: the old rule existed so a caller could
 * not reach the full set by OMITTING a filter, and there is no filter here now.
 */
export const GET = withUser(async (_req, _ctx, userId) => {
  return NextResponse.json({ images: await listUserImages(userId, { kind: "all" }) });
});

// Belt-and-braces duration ceiling (§3.3): the provider wall clock is 90s
// (GENERATION_TIMEOUT_MS); this bounds the whole handler even if an upstream
// misbehaves in a way AbortSignal.timeout misses.

const BodySchema = z.object({
  modelId: z.string().min(1).max(100),
  // Exactly ONE subject: every generated image roots in an owned character
  // lineage or persona (§10.2 — the DB CHECK is the last line of defense).
  // Named by humane SHORT refs (§10 A2/A7 — the `characterLineageId`/`personaId`
  // spellings died with the uuid currency). Both resolvers are userId-scoped, so
  // an unowned ref is the same `subject_not_found` an unknown one gets.
  subject: z
    .object({
      characterRef: z.string().min(1).max(200).optional(),
      personaRef: z.string().min(1).max(200).optional(),
    })
    .refine(
      (s) => (s.characterRef ? 1 : 0) + (s.personaRef ? 1 : 0) === 1,
      "exactly one of characterRef or personaRef is required",
    ),
  prompt: z.string().min(1).max(4_000),
  // Chat image mode: which chat, and under which message, the result card
  // lands — persisted so a reload rebuilds the card (0096). The chat ref is
  // resolved userId-scoped below, so another user's chat is `chat_not_found`.
  anchor: z
    .object({
      chatRef: z.string().min(1).max(200),
      afterIndex: z.number().int().min(0),
    })
    .optional(),
  // No `negative`, no `seed` (audit CH-M3): no in-app client ever sent them,
  // and a caller-supplied negative ("adult, mature") is a lever aimed at the
  // one refusal axis. Unknown keys are stripped, so an old caller still gets a
  // render — with the catalog's negatives and a fresh seed.
});


/**
 * Generate an image — a POST that CREATES one, so it is a POST to the collection
 * (§10 A5). It was `POST /api/images/generate`; the verb is gone because that is
 * already what POST to a collection means.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { modelId, subject, prompt, anchor } = parsed.data;
  const chat = anchor ? await resolveChatRef(userId, anchor.chatRef) : null;
  if (anchor && !chat) {
    return NextResponse.json({ error: "Chat not found.", code: "chat_not_found" }, { status: 404 });
  }
  // The image prompt and its anchor into the chat are persisted server-side.
  if (isPrivateChat(chat)) return privateChatResponse("Image generation");

  const result = await generateImage(userId, {
    modelId,
    characterLineageId: subject.characterRef
      ? ((await resolveLineageRef(userId, subject.characterRef))?.id ?? undefined)
      : undefined,
    personaId: subject.personaRef
      ? ((await resolvePersonaRef(userId, subject.personaRef))?.id ?? undefined)
      : undefined,
    prompt,
    // The typed words, kept as typed: the only prompt shown back (VT-100).
    userPrompt: prompt,
    // Human-typed: the seam prepends the subject anchor / pinned identity
    // (audit CH-A1/CH-A2) — the one opening the textarea cannot delete.
    rawPrompt: true,
    ...(chat && anchor ? { chatId: chat.id, anchorIndex: anchor.afterIndex } : {}),
    // Interactive caller: a provider job that misses the deadline goes
    // durable (202 + task ref) instead of a refund + spinner.
    durable: { origin: "images" },
  });
  if (!result.ok && result.code === "pending" && result.taskRef) {
    return NextResponse.json({ pending: true, taskId: result.taskRef }, { status: GENERATE_ERROR_STATUS.pending });
  }
  if (result.ok) {
    return NextResponse.json({
      // The humane ref (§10 A2) — what every later call about this image takes.
      id: result.ref,
      hash: result.hash,
      ...imageTierUrls(result.hash),
      explicit: result.explicit,
      verdict: result.verdict,
    });
  }

  const headers = result.retryAfterSec ? { "Retry-After": String(result.retryAfterSec) } : undefined;
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
      ...(result.availableMicro != null ? { availableMicro: result.availableMicro } : {}),
      ...(result.requiredMicro != null ? { requiredMicro: result.requiredMicro } : {}),
      // Also in the body: the studio auto-retries a rate-limited generation and
      // fetch gives JS no portable access to the Retry-After header here.
      ...(result.retryAfterSec != null ? { retryAfterSec: result.retryAfterSec } : {}),
    },
    { status: GENERATE_ERROR_STATUS[result.code], headers },
  );
});
