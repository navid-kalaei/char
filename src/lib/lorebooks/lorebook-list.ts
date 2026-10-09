import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import {
  characterCard,
  characterLineage,
  db,
  lorebook,
  lorebookCharacter,
  lorebookEntry,
} from "@/db/index";
import type { LorebookListRow } from "@/lib/lorebooks/lorebook-types";
import { listPersonas } from "@/lib/personas/personas";

/**
 * One page of the /lorebooks manager, newest first, paged in SQL (mobile M-24:
 * the page rendered every book with every entry). Each row carries what the
 * manager shows — chip names and an entry count — not the entries.
 */
export async function listLorebookRows(
  userId: string,
  { offset, limit }: { offset: number; limit: number },
): Promise<{ items: LorebookListRow[]; total: number }> {
  const [books, totals, personaStore] = await Promise.all([
    db
      .select({
        id: lorebook.id,
        shortId: lorebook.shortId,
        name: lorebook.name,
        description: lorebook.description,
        globallyEnabled: lorebook.globallyEnabled,
      })
      .from(lorebook)
      .where(eq(lorebook.userId, userId))
      // `id` breaks ties on the ms timestamp so a row never shifts between pages.
      .orderBy(desc(lorebook.createdAt), desc(lorebook.id))
      .limit(limit)
      .offset(offset),
    db.select({ n: count() }).from(lorebook).where(eq(lorebook.userId, userId)),
    listPersonas(userId),
  ]);
  const total = totals[0]?.n ?? 0;
  if (books.length === 0) return { items: [], total };

  // Both child reads are scoped through the page's own (user-scoped) book ids.
  const ids = books.map((b) => b.id);
  const [entryCounts, links] = await Promise.all([
    db
      .select({ lorebookId: lorebookEntry.lorebookId, n: count() })
      .from(lorebookEntry)
      .where(inArray(lorebookEntry.lorebookId, ids))
      .groupBy(lorebookEntry.lorebookId),
    db
      .select({
        lorebookId: lorebookCharacter.lorebookId,
        // A deleted character's binding stays; it reads "Unknown", as it did
        // when the page looked names up in the (tombstone-free) library.
        name: sql<string | null>`case when ${characterLineage.deletedAt} is null then ${characterCard.card}->>'name' end`,
      })
      .from(lorebookCharacter)
      .innerJoin(
        characterLineage,
        and(eq(characterLineage.id, lorebookCharacter.characterId), eq(characterLineage.userId, userId)),
      )
      .leftJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
      .where(inArray(lorebookCharacter.lorebookId, ids)),
  ]);
  const entriesOf = new Map(entryCounts.map((r) => [r.lorebookId, r.n]));
  const namesOf = new Map<string, string[]>();
  for (const l of links) {
    namesOf.set(l.lorebookId, [...(namesOf.get(l.lorebookId) ?? []), l.name ?? "Unknown"]);
  }

  return {
    total,
    items: books.map((b) => ({
      ref: b.shortId,
      name: b.name,
      description: b.description,
      globallyEnabled: b.globallyEnabled,
      characterNames: namesOf.get(b.id) ?? [],
      // A persona's `lorebook` is free text naming the book by ref or by name.
      personaNames: personaStore.personas
        .filter((p) => {
          const want = p.lorebook?.trim().toLowerCase().replace(/\.json$/, "");
          return !!want && (want === b.shortId.toLowerCase() || want === b.name.toLowerCase());
        })
        .map((p) => p.name || "(unnamed)"),
      entryCount: entriesOf.get(b.id) ?? 0,
    })),
  };
}
