// Paid characters — the server half (the numbers and the price function are in
// character-pricing.ts). Four things live here and NOWHERE else:
//
//   • `canUseCharacter`     THE access predicate. Every door that hands a user
//                           a usable copy of a public character (clone, remix,
//                           fork) and the character page's preview ask it.
//   • `mayPriceCharacters`  who may put a price on a publication. Admins today;
//                           a marketplace widens THIS, not a call site.
//   • `setCharacterPrice`   the ONE writer of the price and sale columns (the
//                           publish core and the admin PATCH both call it), and
//                           of the `character_price_change` audit row.
//   • `unlockCharacter`     the ONE money path: paid balance only
//                           (`withPaidOnlyDebit` — never promo or welcome
//                           credit), the debit and the row it buys commit
//                           together, idempotent on the live-unlock check under
//                           the wallet lock. Same shape as the Privacy Pass.
//
// A refund or a chargeback REVERSES the sale (`reverseUnlock`): the price paid
// goes back to the wallet and the unlock is revoked. In v1 a revoked buyer
// loses new copies and new versions; a copy they already made keeps working.
// The lineage stamp (`character_lineage.unlock_id`) is what a per-turn check
// would read if that ever needs tightening.

import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import {
  characterPointer,
  characterPriceChange,
  characterRemix,
  characterUnlock,
  db,
  publishedCharacter,
  publishedCharacterVersion,
} from "@/db/index";
import { isActiveAdmin } from "@/lib/auth/current-user";
import { adjust, getPaidBalanceMicro, withPaidOnlyDebit } from "@/lib/billing/wallet";
import { imageCarriesText } from "@/lib/characters/card-sanitizer";
import { getAvatar, getCard } from "@/lib/characters/character-store";
import { liveOnly, type CatalogEntry } from "@/lib/characters/published-catalog";
import { characterUnlockUrl } from "@/lib/community/urls";
import {
  CHARACTER_LOCKED_CODE,
  CHARACTER_UNLOCK_REFUND_SOURCE,
  CHARACTER_UNLOCK_SOURCE,
  effectivePrice,
  saleStartRefusal,
  type PriceFields,
  type PriceView,
  type SaleInput,
  type SaleRefusal,
  type UnlockRevokedReason,
} from "@/lib/community/character-pricing";
import { nowMs } from "@/lib/now";
import { reportError } from "@/lib/report-error";
import { recipientForUser } from "@/lib/billing/notify";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { sendEmailBestEffort } from "@/lib/email/send";
import { characterUnlockEmail } from "@/lib/email/templates";
import { characterUrl } from "@/lib/community/urls";

// ── access ───────────────────────────────────────────────────────────────────

export type CharacterAccess =
  | { ok: true; reason: "free" | "owner"; unlockId: null }
  /** `unlockId` is what a copy made now is stamped with. */
  | { ok: true; reason: "unlocked"; unlockId: string }
  | { ok: false; reason: "locked"; price: PriceView };

/** What the predicate needs of a publication — both `CatalogEntry` and
 *  `PublishedCharacterRow` satisfy it. */
export type PricedPublication = Pick<
  CatalogEntry,
  "publicId" | "sourceUserId" | "priceMicro" | "salePriceMicro" | "saleEndsAt"
>;

async function liveUnlockId(userId: string, publicId: string): Promise<string | null> {
  const rows = await db
    .select({ id: characterUnlock.id })
    .from(characterUnlock)
    .where(
      and(eq(characterUnlock.userId, userId), eq(characterUnlock.publicId, publicId), isNull(characterUnlock.revokedAt)),
    )
    .limit(1);
  return rows[0]?.id ?? null;
}

/** THE predicate: may this viewer use (chat with, copy, remix, fork, read the
 *  definition of) this published character? A guest is `userId = null`. */
export async function canUseCharacter(
  userId: string | null,
  entry: PricedPublication,
  now: number = nowMs(),
): Promise<CharacterAccess> {
  const price = effectivePrice(entry, now);
  if (!price) return { ok: true, reason: "free", unlockId: null };
  if (userId === null) return { ok: false, reason: "locked", price };
  if (userId === entry.sourceUserId) return { ok: true, reason: "owner", unlockId: null };
  const unlockId = await liveUnlockId(userId, entry.publicId);
  return unlockId ? { ok: true, reason: "unlocked", unlockId } : { ok: false, reason: "locked", price };
}

/** Every character this user holds a live unlock for — the per-viewer half of
 *  a grid of cards (one query, like the `saved` set). */
export async function listUnlockedPublicIds(userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ publicId: characterUnlock.publicId })
    .from(characterUnlock)
    .where(and(eq(characterUnlock.userId, userId), isNull(characterUnlock.revokedAt)));
  return new Set(rows.map((r) => r.publicId));
}

/** The ONE refusal a locked door answers with. 402 like `insufficient_credit`:
 *  a money state the client resolves by sending the user to `unlockUrl`, not a
 *  permission error. */
export function characterLockedResponse(publicId: string, price: PriceView): NextResponse {
  return NextResponse.json(
    {
      code: CHARACTER_LOCKED_CODE,
      error: "Unlock this character to use it.",
      price,
      unlockUrl: characterUnlockUrl(publicId),
    },
    { status: 402 },
  );
}

// ── pricing ──────────────────────────────────────────────────────────────────

/** Who may put a price on a publication. THE marketplace seam: today only an
 *  active admin (2FA-satisfied — never a raw role check); selling by users
 *  widens this one predicate and adds the payout side, nothing else moves. */
export function mayPriceCharacters(user: Parameters<typeof isActiveAdmin>[0]): boolean {
  return isActiveAdmin(user);
}

const PRICE_REFUSAL_MESSAGE = {
  not_found: "That character isn't published.",
  price_unscreened: "Only a character whose current version passed the content screen cleanly can be sold.",
  price_remix: "A remix of someone else's character can't be sold.",
  price_has_holders: "Other people already hold a copy of this character, so it has to stay free.",
  price_avatar_carries_card:
    "This character's portrait still embeds its card file. Give it a fresh portrait before selling it.",
  sale_active: "A sale is running. End it before changing the price or starting another.",
  sale_needs_price: "Only a paid character can go on sale.",
  sale_not_lower: "The sale price must be lower than the list price.",
  sale_end_invalid: "Pick a sale end that is in the future and at most 30 days away.",
  sale_too_soon:
    "A sale can start only after the list price has been unchanged, and no sale has run, for 30 days — the crossed-out price has to be the real recent price.",
} as const satisfies Record<string, string>;
export type PriceRefusal = keyof typeof PRICE_REFUSAL_MESSAGE;
// Compile-time: every sale rule the pure module can return has a message here.
void (null as unknown as SaleRefusal satisfies PriceRefusal);

export function priceRefusalMessage(code: PriceRefusal): string {
  return PRICE_REFUSAL_MESSAGE[code];
}

/**
 * May this publication go from free to PAID? The four things that must hold:
 * the version on sale passed the screen cleanly, it is the seller's own work
 * (not a remix), nobody else already holds a free copy, and no served avatar
 * still carries the card it was imported with. `publicId` is null for a
 * publication that does not exist yet (nobody can hold a copy of it).
 */
export async function becomingPaidRefusal(args: {
  publicId: string | null;
  sourceUserId: string;
  sourceLineageId: string;
  /** The card that will be the current version. */
  cardId: string;
  /** That version's stored screen verdict. */
  verdict: string | null;
}): Promise<PriceRefusal | null> {
  if (args.verdict !== "allow") return "price_unscreened";
  const remix = await db
    .select({ one: sql<number>`1` })
    .from(characterRemix)
    .where(eq(characterRemix.lineageId, args.sourceLineageId))
    .limit(1);
  if (remix.length > 0) return "price_remix";

  const cardIds = new Set([args.cardId]);
  if (args.publicId !== null) {
    // A pointer with source 'public' on any of its versions = a copy taken
    // from the catalog (clone, remix and fork all write that source).
    const holders = await db
      .select({ one: sql<number>`1` })
      .from(characterPointer)
      .innerJoin(publishedCharacterVersion, eq(publishedCharacterVersion.cardId, characterPointer.cardId))
      .where(
        and(
          eq(publishedCharacterVersion.publicId, args.publicId),
          eq(characterPointer.source, "public"),
          ne(characterPointer.userId, args.sourceUserId),
        ),
      )
      .limit(1);
    if (holders.length > 0) return "price_has_holders";
    // Every version stays startable, so every version's portrait stays served.
    const versions = await db
      .select({ cardId: publishedCharacterVersion.cardId })
      .from(publishedCharacterVersion)
      .where(eq(publishedCharacterVersion.publicId, args.publicId));
    for (const v of versions) cardIds.add(v.cardId);
  }
  for (const cardId of cardIds) {
    const avatarHash = (await getCard(cardId))?.avatarHash ?? null;
    const bytes = avatarHash ? await getAvatar(avatarHash) : null;
    if (bytes && imageCarriesText(bytes)) return "price_avatar_carries_card";
  }
  return null;
}

export interface PriceChange {
  /** `undefined` = keep; `null` = make it free. */
  priceMicro?: number | null;
  /** `undefined` = keep; `null` = end the running sale now. */
  sale?: SaleInput | null;
}

export type SetPriceResult =
  | { ok: true; price: PriceFields; changed: boolean }
  | { ok: false; code: PriceRefusal; message: string };

/**
 * THE price writer. One transaction, the publication row locked, so two admin
 * tabs cannot interleave. Rules beyond the ladder (which zod enforces at the
 * boundary):
 *   • free → paid only when `becomingPaidRefusal` allows it;
 *   • a list-price change clears the sale columns and restarts the 30-day
 *     clock (`priced_at`), and is refused while a sale runs unless the same
 *     call ends that sale;
 *   • a sale starts only when `saleStartRefusal` allows it, and a running sale
 *     can only be ended, never edited.
 * Every real change appends a `character_price_change` row.
 */
export async function setCharacterPrice(
  publicId: string,
  actorUserId: string,
  change: PriceChange,
  now: number = nowMs(),
): Promise<SetPriceResult> {
  const refuse = (code: PriceRefusal): SetPriceResult => ({ ok: false, code, message: priceRefusalMessage(code) });
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(publishedCharacter)
      .where(and(eq(publishedCharacter.publicId, publicId), liveOnly()))
      .limit(1)
      .for("update");
    const row = rows[0];
    if (!row) return refuse("not_found");

    const saleActive = row.saleEndsAt !== null && row.saleEndsAt > now;
    const nextList = change.priceMicro === undefined ? row.priceMicro : change.priceMicro;
    const listChanged = nextList !== row.priceMicro;
    let next = {
      priceMicro: row.priceMicro,
      salePriceMicro: row.salePriceMicro,
      saleEndsAt: row.saleEndsAt,
      pricedAt: row.pricedAt,
    };

    if (listChanged) {
      if (saleActive && change.sale !== null) return refuse("sale_active");
      if (nextList !== null && row.priceMicro === null) {
        const version = await tx
          .select({ verdict: publishedCharacterVersion.screenVerdict })
          .from(publishedCharacterVersion)
          .where(
            and(eq(publishedCharacterVersion.publicId, publicId), eq(publishedCharacterVersion.seq, row.currentSeq)),
          )
          .limit(1);
        const refusal = await becomingPaidRefusal({
          publicId,
          sourceUserId: row.sourceUserId,
          sourceLineageId: row.sourceLineageId,
          cardId: row.cardId,
          verdict: version[0]?.verdict ?? null,
        });
        if (refusal) return refuse(refusal);
      }
      next = { priceMicro: nextList, salePriceMicro: null, saleEndsAt: null, pricedAt: now };
    } else if (change.sale === null && saleActive) {
      // End it now. The columns stay so the 30-day rule can read when it ended.
      next.saleEndsAt = now;
    }

    if (change.sale) {
      if (saleActive) return refuse("sale_active");
      const refusal = saleStartRefusal({
        listPriceMicro: next.priceMicro,
        pricedAt: next.pricedAt,
        lastSaleEndsAt: next.saleEndsAt,
        sale: change.sale,
        now,
      });
      if (refusal) return refuse(refusal);
      next.salePriceMicro = change.sale.priceMicro;
      next.saleEndsAt = change.sale.endsAt;
    }

    const price: PriceFields = {
      priceMicro: next.priceMicro,
      salePriceMicro: next.salePriceMicro,
      saleEndsAt: next.saleEndsAt,
    };
    const changed =
      next.priceMicro !== row.priceMicro ||
      next.salePriceMicro !== row.salePriceMicro ||
      next.saleEndsAt !== row.saleEndsAt;
    if (!changed) return { ok: true, price, changed: false };

    await tx.update(publishedCharacter).set(next).where(eq(publishedCharacter.publicId, publicId));
    await tx.insert(characterPriceChange).values({ id: randomUUID(), publicId, actorUserId, ...price, createdAt: now });
    return { ok: true, price, changed: true };
  });
}

/** The audit row for a publication BORN with a price (`upsertPublished`'s
 *  `initialPriceMicro`) — the one price that does not pass through
 *  `setCharacterPrice`, because the row did not exist to lock. */
export async function recordBirthPrice(publicId: string, actorUserId: string, priceMicro: number, now: number = nowMs()): Promise<void> {
  await db.insert(characterPriceChange).values({
    id: randomUUID(),
    publicId,
    actorUserId,
    priceMicro,
    salePriceMicro: null,
    saleEndsAt: null,
    createdAt: now,
  });
}

// ── the purchase ─────────────────────────────────────────────────────────────

export type UnlockResult =
  | { kind: "unlocked"; unlockId: string; priceMicro: number; cardId: string }
  | { kind: "already"; unlockId: string }
  /** Nothing to buy: the character is free, or the caller owns it. */
  | { kind: "free" }
  | { kind: "not_found" }
  /** The price moved between the dialog rendering and the click (a sale
   *  started or ended, an admin edit). Nothing is charged; the dialog re-renders. */
  | { kind: "price_changed"; price: PriceView }
  | { kind: "insufficient"; priceMicro: number; paidAvailableMicro: number };

export async function unlockCharacter(
  userId: string,
  publicId: string,
  opts: { expectedPriceMicro: number; consentAt: number; attemptKey: string },
  now: number = nowMs(),
): Promise<UnlockResult> {
  return withPaidOnlyDebit(userId, async ({ tx, paidAvailableMicro, debitPaidOnly }): Promise<UnlockResult> => {
    const rows = await tx
      .select()
      .from(publishedCharacter)
      .where(and(eq(publishedCharacter.publicId, publicId), liveOnly()))
      .limit(1);
    const row = rows[0];
    if (!row) return { kind: "not_found" };
    const price = effectivePrice(row, now);
    if (!price || row.sourceUserId === userId) return { kind: "free" };

    // Idempotency: one LIVE unlock per (user, character), checked under the
    // wallet lock — a double click, a retry and a second tab all land here.
    const existing = await tx
      .select({ id: characterUnlock.id })
      .from(characterUnlock)
      .where(
        and(eq(characterUnlock.userId, userId), eq(characterUnlock.publicId, publicId), isNull(characterUnlock.revokedAt)),
      )
      .limit(1);
    if (existing[0]) return { kind: "already", unlockId: existing[0].id };

    if (price.priceMicro !== opts.expectedPriceMicro) return { kind: "price_changed", price };
    if (paidAvailableMicro < price.priceMicro) {
      return { kind: "insufficient", priceMicro: price.priceMicro, paidAvailableMicro };
    }

    const unlockId = randomUUID();
    await tx.insert(characterUnlock).values({
      id: unlockId,
      userId,
      publicId,
      sellerUserId: row.sourceUserId,
      priceMicro: price.priceMicro,
      listPriceMicro: price.listPriceMicro,
      versionSeq: row.currentSeq,
      createdAt: now,
    });
    const debit = await debitPaidOnly({
      amountMicro: price.priceMicro,
      source: CHARACTER_UNLOCK_SOURCE,
      refId: unlockId,
      cogs: { kind: "none", reason: "no_cogs" },
      // consentAt: the express consent to immediate access, on the receipt's own row.
      meta: {
        kind: CHARACTER_UNLOCK_SOURCE,
        publicId,
        versionSeq: row.currentSeq,
        listPriceMicro: price.listPriceMicro,
        consentAt: opts.consentAt,
        attemptKey: opts.attemptKey,
      },
    });
    // Unreachable (the balance was checked above under the same lock, the ref
    // id is fresh) — but a row without its debit must never commit.
    if (!debit.ok || !debit.applied) throw new Error("character-unlock: debit did not apply");
    return { kind: "unlocked", unlockId, priceMicro: price.priceMicro, cardId: row.cardId };
  });
}

/** The receipt — the durable confirmation of a wallet-funded purchase. Sent
 *  after the unlock committed; best-effort, never throws (the unlock stands). */
export async function sendUnlockReceipt(
  userId: string,
  unlock: { publicId: string; cardId: string; priceMicro: number },
  now: number = nowMs(),
): Promise<void> {
  try {
    const who = await recipientForUser(userId);
    if (!who) return;
    const name = (await getCard(unlock.cardId))?.card.name?.trim() || "your character";
    await sendEmailBestEffort(
      characterUnlockEmail(
        who.email,
        {
          characterName: name,
          priceUsd: unlock.priceMicro / MICRO_PER_USD,
          date: new Date(now).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }),
          characterUrl: `${resolveAppUrl()}${characterUrl(unlock.publicId, name)}`,
        },
        who,
      ),
      "character-unlock:receipt",
    );
  } catch (err) {
    reportError("character-unlock.email", err, { publicId: unlock.publicId });
  }
}

// ── reversal (refund, chargeback) ────────────────────────────────────────────

/**
 * Undo one sale: credit the price PAID back to the wallet, then revoke the
 * unlock. Credit first — it is idempotent on (source, unlock id), so a crash
 * between the two steps converges on a retry and can never pay twice.
 */
export async function reverseUnlock(
  unlock: { id: string; userId: string; priceMicro: number },
  reason: UnlockRevokedReason,
  now: number = nowMs(),
): Promise<void> {
  await adjust({
    userId: unlock.userId,
    amountMicro: unlock.priceMicro,
    kind: "adjustment",
    source: CHARACTER_UNLOCK_REFUND_SOURCE,
    refId: unlock.id,
    meta: { kind: CHARACTER_UNLOCK_REFUND_SOURCE, unlockId: unlock.id, reason },
  });
  await db
    .update(characterUnlock)
    .set({ revokedAt: now, revokedReason: reason })
    .where(and(eq(characterUnlock.id, unlock.id), isNull(characterUnlock.revokedAt)));
}

export interface UserUnlock {
  id: string;
  publicId: string;
  priceMicro: number;
  createdAt: number;
  revokedAt: number | null;
  revokedReason: UnlockRevokedReason | null;
}

/** One user's unlocks, newest first (the admin billing page). */
export async function listUserUnlocks(userId: string): Promise<UserUnlock[]> {
  return db
    .select({
      id: characterUnlock.id,
      publicId: characterUnlock.publicId,
      priceMicro: characterUnlock.priceMicro,
      createdAt: characterUnlock.createdAt,
      revokedAt: characterUnlock.revokedAt,
      revokedReason: characterUnlock.revokedReason,
    })
    .from(characterUnlock)
    .where(eq(characterUnlock.userId, userId))
    .orderBy(desc(characterUnlock.createdAt));
}

/** The admin's "refund & revoke". Scoped by the target user: an unlock id that
 *  belongs to someone else is the same miss as one that does not exist. */
export async function refundUnlock(
  userId: string,
  unlockId: string,
): Promise<"refunded" | "already" | "not_found"> {
  const rows = await db
    .select({ id: characterUnlock.id, userId: characterUnlock.userId, priceMicro: characterUnlock.priceMicro, revokedAt: characterUnlock.revokedAt })
    .from(characterUnlock)
    .where(and(eq(characterUnlock.id, unlockId), eq(characterUnlock.userId, userId)))
    .limit(1);
  const unlock = rows[0];
  if (!unlock) return "not_found";
  if (unlock.revokedAt !== null) return "already";
  await reverseUnlock(unlock, "refund");
  return "refunded";
}

/**
 * The clawback hook (beside `endPassIfOverdrawn`, and BEFORE it): after a
 * refund or dispute took money back, PAID balance below zero means the user
 * spent money they no longer have. Reverse their newest unlocks until it is not
 * — the sale is undone, the wallet is not left in debt for it, and unlocks
 * bought with other money are untouched. Best-effort, never throws.
 */
export async function reverseUnlocksIfOverdrawn(userId: string, reason: UnlockRevokedReason): Promise<void> {
  try {
    // ponytail: bounded loop, one reversal per pass; nobody holds 200 unlocks.
    for (let i = 0; i < 200; i++) {
      if ((await getPaidBalanceMicro(userId)) >= 0) return;
      const newest = await db
        .select({ id: characterUnlock.id, userId: characterUnlock.userId, priceMicro: characterUnlock.priceMicro })
        .from(characterUnlock)
        .where(and(eq(characterUnlock.userId, userId), isNull(characterUnlock.revokedAt)))
        .orderBy(desc(characterUnlock.createdAt))
        .limit(1);
      const unlock = newest[0];
      if (!unlock) return;
      await reverseUnlock(unlock, reason);
    }
  } catch (err) {
    reportError("character-unlock.clawback-reverse", err, { userId });
  }
}

/** "N unlocked · $X" for the admin's price dialog. Revoked sales don't count. */
export async function unlockStats(publicId: string): Promise<{ count: number; revenueMicro: number }> {
  const rows = await db
    .select({
      count: sql<string>`COUNT(*)`,
      revenue: sql<string>`COALESCE(SUM(${characterUnlock.priceMicro}), 0)`,
    })
    .from(characterUnlock)
    .where(and(eq(characterUnlock.publicId, publicId), isNull(characterUnlock.revokedAt)));
  return { count: Number(rows[0]?.count ?? 0), revenueMicro: Number(rows[0]?.revenue ?? 0) };
}
