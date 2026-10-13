// The studio picker's OWN-character rows (`StudioPickerCharacter`), paged,
// ordered and searched by the /characters library's one query
// (`pageLineageIds`): `GET /api/characters?shape=studio` serves them, and the
// studio pages render their bounded sections from the same function. Never a
// second search predicate over the library — only the row shape differs.

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { generatedImage } from "@/db/schema/images";
import { studioSession } from "@/db/schema/studio";
import { getCharactersByLineageIds } from "@/lib/characters/characters";
import { lastChattedAt, pageLineageIds } from "@/lib/characters/library-page";
import type { LibraryOrder } from "@/lib/characters/library-sort";
import type { StudioPickerPage } from "@/lib/studio/studio-schema";

/** Per lineage, over this page's ids only: last studio session activity and
 *  viewer-owned generated-image count. */
async function studioStats(userId: string, ids: string[]) {
  const [sessions, images] = await Promise.all([
    db
      .select({
        lineageId: studioSession.characterLineageId,
        at: sql<number>`max(${studioSession.updatedAt})`.mapWith(Number),
      })
      .from(studioSession)
      .where(and(eq(studioSession.userId, userId), inArray(studioSession.characterLineageId, ids)))
      .groupBy(studioSession.characterLineageId),
    db
      .select({ lineageId: generatedImage.characterLineageId, n: sql<number>`count(*)`.mapWith(Number) })
      .from(generatedImage)
      .where(and(eq(generatedImage.userId, userId), inArray(generatedImage.characterLineageId, ids)))
      .groupBy(generatedImage.characterLineageId),
  ]);
  return {
    studioAt: new Map(sessions.map((r) => [r.lineageId, r.at])),
    imageCount: new Map(images.flatMap((r) => (r.lineageId ? [[r.lineageId, r.n] as const] : []))),
  };
}

export async function studioPickerPage(
  userId: string,
  order: LibraryOrder,
  opts: { offset: number; limit: number; q?: string; favoritesOnly?: boolean },
): Promise<StudioPickerPage> {
  const { ids, total } = await pageLineageIds(userId, order, { ...opts, q: opts.q ?? "" });
  if (ids.length === 0) return { items: [], total };
  const [rows, chatted, { studioAt, imageCount }] = await Promise.all([
    getCharactersByLineageIds(userId, ids),
    lastChattedAt(userId, ids),
    studioStats(userId, ids),
  ]);
  return {
    // `Character.id` is the humane ref; the maps are keyed by lineage id.
    items: rows.map(({ lineageId, character: c }) => {
      const studioUsedAt = studioAt.get(lineageId) ?? 0;
      return {
        ref: c.id,
        name: c.name,
        avatarPath: c.avatarPath,
        favorite: c.favorite,
        lastUsedAt: Math.max(studioUsedAt, chatted.get(lineageId) ?? 0),
        studioUsedAt,
        imageCount: imageCount.get(lineageId) ?? 0,
      };
    }),
    total,
  };
}
