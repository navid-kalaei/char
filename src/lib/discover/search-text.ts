// `published_character.search_text` — the haystack Discover's search reads
// (server-side-search migration, Prompt 3). ONE composition, three writers:
//
//   • the publish core (`community/published-characters.ts`) on every publish /
//     republish, through `upsertPublished({ searchText })`;
//   • the admin tag edit (`public-library.editCharacterTags` → `setCatalogTags`),
//     because the tags are part of the haystack;
//   • a handle claim (`community/handles.claimHandle` → `refreshSearchTextForUser`),
//     because the creator's `@handle` is part of it too — a character published
//     before its creator picked a handle would otherwise never match "@them".
//
// Plus the backfill for rows written before the column existed, which uses the
// SAME function (`backfillSearchText`, run at boot and by
// `npm run discover:backfill-search-text`) — never a SQL re-spelling of the
// field list, so the write path and the backfill cannot drift.
//
// Never computed client-side: the client's filtered view is the server's
// answer, and what the index serves is what the row holds.

import { and, eq, sql, type SQL } from "drizzle-orm";
import { db, publishedCharacter } from "@/db/index";
import { user } from "@/db/schema/auth";
import { publicCardToCharacter } from "@/lib/characters/characters";
import { getCards } from "@/lib/characters/character-store";
import { parseCatalogTags } from "@/lib/characters/published-catalog";
import { characterSearchText, type SearchableCard } from "@/lib/characters/search-text";

/** The haystack: the card's `characterSearchFields` plus "@handle" (when the
 *  creator has one), lower-cased once. The one composition every writer and
 *  the studio's community picker (`listGenerableCharacters`) share. */
export function publishedSearchText(card: SearchableCard, handle: string | null | undefined): string {
  return characterSearchText(card, handle ? [`@${handle}`] : []);
}

const BATCH = 500;

export interface SearchTextRewriteResult {
  updated: number;
  /** Rows whose card does not parse — left as they were. */
  unparseable: number;
}

/**
 * Recompute `search_text` for every catalog row matching `where` (any
 * liveness — a tombstoned row is never searched, but keeping it current costs
 * nothing and a restored archive must not come back stale). Key-set paged on
 * the PK so an unparseable row is passed over once per run, never looped on.
 */
async function rewriteSearchText(where: SQL): Promise<SearchTextRewriteResult> {
  let updated = 0;
  let unparseable = 0;
  let after = "";
  for (;;) {
    const rows = await db
      .select({
        publicId: publishedCharacter.publicId,
        cardId: publishedCharacter.cardId,
        tagsOverride: publishedCharacter.tagsOverride,
        publishedAt: publishedCharacter.publishedAt,
        handle: user.handle,
      })
      .from(publishedCharacter)
      // LEFT: a publication outlives its publisher's account (§1.3); then
      // there is no handle to fold in, which is also the right haystack.
      .leftJoin(user, eq(user.id, publishedCharacter.sourceUserId))
      .where(and(where, sql`${publishedCharacter.publicId} > ${after}`))
      .orderBy(publishedCharacter.publicId)
      .limit(BATCH);
    if (rows.length === 0) break;
    const cards = await getCards(rows.map((r) => r.cardId));
    for (const row of rows) {
      const rec = cards.get(row.cardId);
      const character =
        rec &&
        publicCardToCharacter(rec, {
          publicId: row.publicId,
          tagsOverride: parseCatalogTags(row.tagsOverride),
          publishedAt: row.publishedAt,
        });
      if (!character) {
        unparseable++;
        continue;
      }
      await db
        .update(publishedCharacter)
        .set({ searchText: publishedSearchText(character, row.handle) })
        .where(eq(publishedCharacter.publicId, row.publicId));
      updated++;
    }
    const last = rows.at(-1);
    if (!last) break;
    after = last.publicId;
  }
  return { updated, unparseable };
}

/** A creator just claimed their handle: fold "@handle" into every row they
 *  published. Set-once, so this runs at most once per account. */
export function refreshSearchTextForUser(userId: string): Promise<SearchTextRewriteResult> {
  return rewriteSearchText(eq(publishedCharacter.sourceUserId, userId));
}

/** Rows written before migration 0101 (`search_text = ''`). Idempotent: a
 *  filled row is never touched, so it is safe at boot and by hand. */
export function backfillSearchText(): Promise<SearchTextRewriteResult> {
  return rewriteSearchText(eq(publishedCharacter.searchText, ""));
}
