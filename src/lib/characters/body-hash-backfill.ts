// One-shot backfill for `character_card.body_hash` (migration 0089): the hash is
// computed in TS (`cardBodyHash` — the card in its canonical shape, name blanked,
// plus the avatar hash), so SQL can't fill the column for rows written before it
// existed. Idempotent: only NULL rows are touched, in bounded batches, so it is
// safe to run at boot (instrumentation.ts) and again by hand
// (`npm run cards:backfill-body-hash`). A card that can't be parsed stays NULL
// — it can't be published either — and is skipped, not retried forever: the
// query below asks for NULL rows by created_at, so an unparseable row is passed
// over once per run, never looped on.
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, characterCard } from "@/db/index";
import { cardBodyHash } from "@/lib/characters/characters";

const BATCH = 500;

export interface BodyHashBackfillResult {
  updated: number;
  /** Rows whose card does not parse — left NULL. */
  unparseable: number;
}

export async function backfillBodyHashes(): Promise<BodyHashBackfillResult> {
  let updated = 0;
  let unparseable = 0;
  // Key-set pagination on the PK so an unparseable row (still NULL after its
  // batch) never makes the next batch re-read the same page.
  let after = "";
  for (;;) {
    const rows = await db
      .select({ cardId: characterCard.cardId, card: characterCard.card, avatarHash: characterCard.avatarHash })
      .from(characterCard)
      .where(and(isNull(characterCard.bodyHash), sql`${characterCard.cardId} > ${after}`))
      .orderBy(characterCard.cardId)
      .limit(BATCH);
    if (rows.length === 0) break;
    for (const row of rows) {
      const bodyHash = cardBodyHash(row.card, row.avatarHash);
      if (bodyHash === null) {
        unparseable++;
        continue;
      }
      await db.update(characterCard).set({ bodyHash }).where(eq(characterCard.cardId, row.cardId));
      updated++;
    }
    const last = rows.at(-1);
    if (!last) break;
    after = last.cardId;
  }
  return { updated, unparseable };
}
