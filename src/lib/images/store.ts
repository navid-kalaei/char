// generated_image row writes + the params read/write schema (community slice
// 2b). The generation flow (generate.ts) is the only production writer; the row
// is the provenance registry (§10.2), so every insert carries the screen verdict
// and the classifier-stamped explicit flag — never a default.

import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/index";
import { generatedImage } from "@/db/schema/images";
import { deleteBlob } from "@/lib/images/blobs";
import type { ImageScreenVerdict } from "@/lib/community/types";

/** The `params` jsonb contract — what was ACTUALLY sent upstream, recorded for
 *  reproducibility. zod-parsed at every read boundary (fragility rule 4). */
export const generatedImageParamsSchema = z.object({
  checkpoint: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  steps: z.number().int(),
  guidance: z.number(),
  sampler: z.string(),
  /** -1 = provider-chose-random (we don't read the realized seed back). */
  seed: z.number().int(),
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
  negative: string | null;
  params: GeneratedImageParams;
  explicit: boolean;
  screenVerdict: ImageScreenVerdict;
  screenReason: string | null;
  createdAt: number;
}

export async function insertGeneratedImage(row: NewGeneratedImage): Promise<void> {
  await db.insert(generatedImage).values(row);
}

/**
 * Delete the blob for `hash` IFF no non-refused generated_image row still
 * references it (identical bytes are content-addressed to ONE object — another
 * user's allow-verdict twin must keep its bytes). Refused rows never need bytes
 * (§10.3: the row is only the abuse trail). Slice 5's tombstone purge extends
 * this check to `published_image` refs.
 */
export async function deleteBlobIfUnreferenced(hash: string): Promise<void> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(generatedImage)
    .where(and(eq(generatedImage.hash, hash), ne(generatedImage.screenVerdict, "refuse")));
  if ((rows[0]?.n ?? 0) === 0) await deleteBlob(hash);
}
