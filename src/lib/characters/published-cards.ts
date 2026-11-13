/**
 * Catalog rows → display cards: the ONE resolver every "list of published
 * characters" surface renders through (the profile's Characters tab, the remix
 * shelf on `/c/[id]`, and whatever lists them next).
 *
 * It lives beside `published-catalog.ts` rather than inside it because resolving
 * a name means parsing the stored card, which pulls in `characters.ts` — and
 * that module already imports the catalog. Keeping the resolver here keeps the
 * catalog a leaf: importable by the strip-only script loader, and free of an
 * import cycle whose only symptom would be an undefined at module-eval time.
 */

import { and, desc, eq, isNull } from "drizzle-orm";
import { db, publishedCharacter } from "@/db/index";
import { getCard } from "@/lib/characters/character-store";
import { parseStoredCard } from "@/lib/characters/characters";
import { characterUrl } from "@/lib/community/urls";
import { effectivePrice, type PriceView } from "@/lib/community/character-pricing";
import { nowMs } from "@/lib/now";

/** A live publication as a list row renders it: the catalog columns plus the
 *  display name resolved from its current card. */
export interface PublishedCharacterCard {
  publicId: string;
  name: string;
  url: string;
  cardId: string;
  sourceUserId: string;
  chatStartedCount: number;
  publishedAt: number;
  /** What it costs right now; null = free. Viewer-independent on purpose: on
   *  a list it is a fact about the character ("this one is paid"), shown to
   *  everyone — the doors and the character page decide who has to pay. */
  price: PriceView | null;
}

/** The columns every list query selects — one shape in, one card out. */
export interface PublishedCardRow {
  publicId: string;
  cardId: string;
  sourceUserId: string;
  chatStartedCount: number;
  publishedAt: number;
  priceMicro: number | null;
  salePriceMicro: number | null;
  saleEndsAt: number | null;
}

/** Resolve catalog rows to display cards, dropping any whose card is missing or
 *  malformed — the same degrade Discover does, never a nameless tile. */
export async function toPublishedCards(
  rows: PublishedCardRow[],
): Promise<PublishedCharacterCard[]> {
  const now = nowMs();
  const cards = await Promise.all(
    rows.map(async ({ priceMicro, salePriceMicro, saleEndsAt, ...r }) => {
      const record = await getCard(r.cardId);
      const name = record ? parseStoredCard(record.card)?.name : null;
      return name
        ? {
            ...r,
            name,
            url: characterUrl(r.publicId, name),
            price: effectivePrice({ priceMicro, salePriceMicro, saleEndsAt }, now),
          }
        : null;
    }),
  );
  return cards.filter((c): c is PublishedCharacterCard => c !== null);
}

/** The catalog columns a card needs — shared by every list query so a new one
 *  can't select a subset and drift. */
export const publishedCardColumns = {
  publicId: publishedCharacter.publicId,
  cardId: publishedCharacter.cardId,
  sourceUserId: publishedCharacter.sourceUserId,
  chatStartedCount: publishedCharacter.chatStartedCount,
  publishedAt: publishedCharacter.publishedAt,
  priceMicro: publishedCharacter.priceMicro,
  salePriceMicro: publishedCharacter.salePriceMicro,
  saleEndsAt: publishedCharacter.saleEndsAt,
};

/** One creator's LIVE published characters, newest first — the profile's
 *  Characters tab (slice 5b) and the seed set for their family stats (H5). */
export async function listPublishedCharactersForUser(
  sourceUserId: string,
): Promise<PublishedCharacterCard[]> {
  if (!sourceUserId) return [];
  const rows = await db
    .select(publishedCardColumns)
    .from(publishedCharacter)
    .where(
      and(
        eq(publishedCharacter.sourceUserId, sourceUserId),
        isNull(publishedCharacter.archivedAt),
        isNull(publishedCharacter.removedAt),
      ),
    )
    .orderBy(desc(publishedCharacter.publishedAt));
  return toPublishedCards(rows);
}
