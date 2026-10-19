// generated_image row writes + the params read/write schema (community slice
// 2b). The generation flow (generate.ts) is the only production writer; the row
// is the provenance registry (§10.2), so every insert carries the screen verdict
// and the classifier-stamped explicit flag — never a default.

import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/index";
import { generatedImage, imageRenderTask } from "@/db/schema/images";
import { publishedImage } from "@/db/schema/community";
import { deleteBlob, imageObjectKeys } from "@/lib/images/blobs";
import { newPublicId } from "@/lib/short-id";
import type { ImageScreenVerdict } from "@/lib/community/types";
import { activeHoldForHash } from "@/lib/community/legal-hold";

/** The `params` jsonb contract — what was ACTUALLY sent upstream, recorded for
 *  reproducibility. zod-parsed at every read boundary (fragility rule 4). */
export const generatedImageParamsSchema = z.object({
  checkpoint: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  steps: z.number().int(),
  guidance: z.number(),
  sampler: z.string(),
  /** ComfyUI-backed rows only (runpod): the KSampler scheduler sent. */
  scheduler: z.string().optional(),
  /** The seed sent. Minted by generate.ts since 2026-10-11 so a row is always
   *  replayable; legacy `-1` = provider-chose-random, never read back. */
  seed: z.number().int(),
  /** Studio ↪ Reference: the owned image this render continued from. With
   *  `strength` it was the img2img init at that denoise; WITHOUT it the render
   *  was prompt-only (the model can't img2img) — same checkpoint, shape and
   *  seed (+ variant), scene prompt rewritten from the reference's. Optional —
   *  pre-slice-3 rows lack both. */
  referenceImageId: z.string().optional(),
  strength: z.number().optional(),
});
export type GeneratedImageParams = z.infer<typeof generatedImageParamsSchema>;

export interface NewGeneratedImage {
  id: string;
  userId: string;
  characterLineageId: string | null;
  personaId: string | null;
  hash: string;
  modelId: string;
  /** The FINAL user-approved prompt — WITHOUT the catalog's quality prefix
   *  (catalog-owned, applied at call time; image-generator.md §3). */
  prompt: string;
  /** The words the user typed, when there were any (VT-100) — the only prompt
   *  shown back to them. */
  userPrompt: string | null;
  negative: string | null;
  params: GeneratedImageParams;
  explicit: boolean;
  screenVerdict: ImageScreenVerdict;
  screenReason: string | null;
  createdAt: number;
  /** Chat image mode only: the chat + message index the result card sits
   *  under (migration 0096). Absent/null for every other origin. */
  chatId?: string | null;
  anchorIndex?: number | null;
}

/** Inserts the row and returns its humane SHORT ref — minted HERE, not by
 *  callers: it is a storage concern, and one mint site means no generation path
 *  can forget it. Returned because the caller's own response has to carry it
 *  (§10 A2: the client-visible image id IS this ref). */
export async function insertGeneratedImage(row: NewGeneratedImage, renderTaskId: string | null = null): Promise<string> {
  const shortId = newPublicId();
  if (!renderTaskId) {
    await db.insert(generatedImage).values({ ...row, shortId });
    return shortId;
  }
  // Durable render (audit S3): "the bytes landed" and "which task they belong
  // to" are ONE fact, written in one transaction. The task's terminal status is
  // still a separate statement (after the origin attach), but a lost close can
  // no longer re-deliver: the sweeper sees `image_id` and only finishes.
  await db.transaction(async (tx) => {
    await tx.insert(generatedImage).values({ ...row, shortId });
    await tx
      .update(imageRenderTask)
      .set({ imageId: row.id, updatedAt: row.createdAt })
      .where(eq(imageRenderTask.id, renderTaskId));
  });
  return shortId;
}

/**
 * Delete the blob for `hash` IFF nothing still references it (identical bytes are
 * content-addressed to ONE object — another user's allow-verdict twin must keep
 * its bytes). Two reference classes, and BOTH have to be empty:
 *
 *  • a non-refused `generated_image` row — refused rows never need bytes (§10.3:
 *    the row is only the abuse trail);
 *  • a LIVE `published_image` row (slice 5c) — a gallery publication outlives the
 *    private image the publisher deleted, so the object has to outlive it too. A
 *    tombstoned publication doesn't count: nothing serves its bytes any more.
 *
 * Avatars are deliberately absent from this list: the §10.3 crossover COPIES a
 * picked image's bytes into the avatar store (its own `avatarKey(hash)` object),
 * so no avatar has ever depended on this object, and this function never
 * deletes an avatar key (that asymmetry is the point — don't "fix" it;
 * pinned by `test:images` › "Avatar key survives the byte deleter").
 *
 * The two tables are queried separately rather than UNION'd: each is one index
 * probe on `hash`, and the first non-zero short-circuits the second.
 */
export async function deleteBlobIfUnreferenced(hash: string): Promise<void> {
  const priv = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(generatedImage)
    .where(and(eq(generatedImage.hash, hash), ne(generatedImage.screenVerdict, "refuse")));
  if ((priv[0]?.n ?? 0) > 0) return;
  const pub = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(publishedImage)
    .where(and(eq(publishedImage.hash, hash), isNull(publishedImage.removedAt)));
  if ((pub[0]?.n ?? 0) > 0) return;
  // L1: the third probe. Every byte-loss path converges here, so a hold on the
  // hash — or on any account that generated or published it — keeps the object.
  if (await activeHoldForHash(hash)) return;
  // The PNG and its derivatives (tile, view) share one lifecycle — ONE list
  // (`imageObjectKeys`), mirrored by the edge purge; missing = success for each.
  await Promise.all(imageObjectKeys(hash).map((key) => deleteBlob(key)));
}
