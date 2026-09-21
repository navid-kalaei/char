// The one-click card portrait — the §10.2 gate's way through (2026-09-20).
//
// An imported character's portrait can't go public; the fix used to be the
// studio form (a free prompt, a model picker, and — for one day — an img2img
// seed that only Runpod could serve, at cold-start latency). This is the
// replacement: ONE server-side call that writes the prompt FROM THE CARD with
// the same metered wand task the studio uses, renders it on the default model
// (the roster's first enabled row — Venice, seconds), screens it like every
// other generation, and applies it as the portrait (the §10.3 byte copy). The
// user types nothing and picks nothing; the prompt never crosses the client,
// so the publish flow has no free-text lever at all.
//
// Cost = the wand run + one image, both metered exactly as they are elsewhere
// (runTask reserves/settles the derivation; generateImage the render). Not
// durable: Venice is synchronous, and a one-shot that outlives the request has
// nobody waiting to apply it — a timeout refunds and reports, and the user
// simply presses again.

import { randomUUID } from "crypto";
import { getCharacterById } from "@/lib/characters/characters";
import { CharacterEditConflict } from "@/lib/characters/characters";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import { generateImage, type GenerateImageErrorCode } from "@/lib/images/generate";
import { applyImageAsAvatar } from "@/lib/images/library";
import { runTask, recordTaskOutcome } from "@/lib/prompts/task-executor";

export type CardPortraitResult =
  | {
      ok: true;
      image: { id: string; hash: string; url: string; explicit: boolean };
      avatarUrl: string;
      cardId: string;
      version: number | null;
      changed: boolean;
    }
  | {
      ok: false;
      code: GenerateImageErrorCode | "not_found" | "conflict";
      message: string;
      retryAfterSec?: number;
      requiredMicro?: number;
      availableMicro?: number;
    };

export async function createCardPortrait(userId: string, lineageId: string): Promise<CardPortraitResult> {
  // 1. Ownership — userId-scoped, so a foreign lineage is the same miss.
  const character = await getCharacterById(userId, lineageId);
  if (!character) return { ok: false, code: "not_found", message: "Character not found." };

  // 2. The default model: catalog order, first enabled row (there is no
  // `default` flag — see image-default-is-catalog-order).
  const model = (await getPublicImageCatalog())[0];
  if (!model) {
    return { ok: false, code: "model_unavailable", message: "Image generation isn't available right now." };
  }

  // 3. The prompt, written from the card by the SAME task the studio's wand
  // runs — metered, rate-limited and bound exactly like a wand press.
  const derived = await runTask({
    userId,
    task: "image_prompt_from_character",
    variables: {
      name: character.name,
      description: character.description,
      personality: character.personality ?? "",
      tags: character.tags.join(", "),
      prompt_format: model.promptFormat,
      hint_tag: model.hintTag,
    },
    groupId: randomUUID(),
    attempt: 1,
  });
  if (!derived.ok) {
    // The wand's own codes map onto the image vocabulary where they overlap;
    // anything else is a generation that didn't happen.
    const code: GenerateImageErrorCode =
      derived.code === "insufficient_balance" || derived.code === "rate_limited" || derived.code === "feature_disabled"
        ? derived.code
        : "generation_failed";
    return {
      ok: false,
      code,
      message: derived.message,
      ...(derived.retryAfterSec != null ? { retryAfterSec: derived.retryAfterSec } : {}),
      ...(derived.requiredMicro != null ? { requiredMicro: derived.requiredMicro } : {}),
      ...(derived.availableMicro != null ? { availableMicro: derived.availableMicro } : {}),
    };
  }
  // The suggestion is being SPENT on, unedited — the honest run-log outcome.
  await recordTaskOutcome({ userId, runRef: derived.runRef, outcome: "accepted", finalText: derived.output });

  // 4. Render (identity anchor prepended by the seam, screened, provenance row).
  const image = await generateImage(userId, {
    modelId: model.id,
    characterLineageId: lineageId,
    prompt: derived.output,
    rawPrompt: true,
  });
  if (!image.ok) {
    return {
      ok: false,
      code: image.code,
      message: image.message,
      ...(image.retryAfterSec != null ? { retryAfterSec: image.retryAfterSec } : {}),
      ...(image.requiredMicro != null ? { requiredMicro: image.requiredMicro } : {}),
      ...(image.availableMicro != null ? { availableMicro: image.availableMicro } : {}),
    };
  }

  // 5. Apply — the §10.3 byte copy into the avatar store as a new card snapshot.
  let applied;
  try {
    applied = await applyImageAsAvatar(userId, image.ref, { kind: "character", characterLineageId: lineageId });
  } catch (err) {
    if (err instanceof CharacterEditConflict) {
      return { ok: false, code: "conflict", message: "This character changed in another tab — reload and try again." };
    }
    throw err;
  }
  if (!applied.ok) {
    return {
      ok: false,
      code: applied.code === "conflict" ? "conflict" : "generation_failed",
      message: applied.message,
    };
  }
  if (applied.kind !== "character") throw new Error("card portrait: applied to a non-character target");
  return {
    ok: true,
    image: { id: image.ref, hash: image.hash, url: image.url, explicit: image.explicit },
    avatarUrl: applied.avatarUrl,
    cardId: applied.cardId,
    version: applied.version,
    changed: applied.changed,
  };
}
