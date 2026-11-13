// Paid characters — the numbers, the wire shapes and the ONE price function.
// Pure and client-safe (no db, no server imports): the Drizzle schema reads the
// closed sets below, and the client prints prices from here. The server half
// is character-unlocks.ts.
//
// A character is free unless its publication carries a list price. The price a
// buyer pays is `effectivePrice(row, now)` — the sale price while a sale is
// running, else the list price. Sale state is DERIVED from the clock: nothing
// sweeps, a sale simply stops applying at `saleEndsAt`.
//
// Drift guard: character-pricing.test.ts fails if a ladder literal is re-typed
// anywhere else in src/.

import { z } from "zod";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

/** The only prices a character may carry, µUSD ($1.99 / $2.99 / $4.99 / $9.99).
 *  A list price is any rung; a sale price is any LOWER rung. Fixed rungs keep
 *  the catalog readable and every price above the card rail's fee floor. */
export const UNLOCK_PRICE_POINTS_MICRO = [1_990_000, 2_990_000, 4_990_000, 9_990_000] as const;
export type UnlockPricePointMicro = (typeof UNLOCK_PRICE_POINTS_MICRO)[number];

export function isUnlockPricePoint(n: unknown): n is UnlockPricePointMicro {
  return (UNLOCK_PRICE_POINTS_MICRO as readonly unknown[]).includes(n);
}

const DAY_MS = 86_400_000;

/** A crossed-out price must be the lowest price of the previous 30 days (EU
 *  Price Indication Directive Art. 6a). Enforced the simple way: a sale may
 *  START only when the list price has not changed, and no sale has run, for
 *  this long. It also means a new character cannot launch "on sale". */
export const SALE_REFERENCE_WINDOW_DAYS = 30;
export const SALE_REFERENCE_WINDOW_MS = SALE_REFERENCE_WINDOW_DAYS * DAY_MS;
/** "Limited time" has to be limited — and this catches a mistyped year. */
export const MAX_SALE_DAYS = 30;
export const MAX_SALE_MS = MAX_SALE_DAYS * DAY_MS;

/** The ledger `source` AND `meta.kind` of an unlock debit; refId = the
 *  `character_unlock.id` it bought. */
export const CHARACTER_UNLOCK_SOURCE = "character_unlock";
/** The ledger `source` AND `meta.kind` of the credit that reverses one; refId
 *  = the same unlock id, so a reversal can only ever apply once. */
export const CHARACTER_UNLOCK_REFUND_SOURCE = "character_unlock_refund";

/** Why an unlock stopped counting. Closed set — the table's CHECK derives from it. */
export const UNLOCK_REVOKED_REASONS = ["refund", "chargeback", "admin"] as const;
export type UnlockRevokedReason = (typeof UNLOCK_REVOKED_REASONS)[number];

/** Wire codes (one spelling for routes and clients). */
export const CHARACTER_LOCKED_CODE = "character_locked";
export const PRICE_CHANGED_CODE = "price_changed";
/** `/c/[id]?unlock=1` — the character page with the unlock dialog open. */
export const UNLOCK_PARAM = "unlock";

/** The price columns of `published_character`. */
export interface PriceFields {
  priceMicro: number | null;
  salePriceMicro: number | null;
  saleEndsAt: number | null;
}

/** What a paid character costs right now. `saleEndsAt` is set exactly when
 *  `priceMicro < listPriceMicro` (a sale is running). */
export const PriceViewSchema = z.object({
  priceMicro: z.number().int().positive(),
  listPriceMicro: z.number().int().positive(),
  saleEndsAt: z.number().int().nullable(),
});
export type PriceView = z.infer<typeof PriceViewSchema>;

/** THE price. `null` = free. Every surface that shows a price and the debit
 *  that charges it call this — never re-derive it from the columns. */
export function effectivePrice(p: PriceFields, now: number): PriceView | null {
  if (p.priceMicro == null) return null;
  const onSale = p.salePriceMicro != null && p.saleEndsAt != null && p.saleEndsAt > now;
  return onSale && p.salePriceMicro != null
    ? { priceMicro: p.salePriceMicro, listPriceMicro: p.priceMicro, saleEndsAt: p.saleEndsAt }
    : { priceMicro: p.priceMicro, listPriceMicro: p.priceMicro, saleEndsAt: null };
}

export const PricePointSchema = z.number().refine(isUnlockPricePoint, "Not a listed price.");
export const SaleInputSchema = z.object({ priceMicro: PricePointSchema, endsAt: z.number().int() });
export type SaleInput = z.infer<typeof SaleInputSchema>;

/** `POST /api/community/characters/[id]/unlock`. `consent: true` is the express
 *  request for immediate access (the withdrawal-right acknowledgement);
 *  `expectedPriceMicro` is the price the dialog showed — a mismatch charges
 *  nothing and answers `price_changed`. */
export const UnlockBodySchema = z.object({
  consent: z.literal(true),
  attemptKey: z.uuid(),
  expectedPriceMicro: z.number().int().positive(),
});

/** The unlock POST's success body (201 new, 200 `already`). */
export const UnlockDoneSchema = z.object({ unlocked: z.literal(true), already: z.boolean().optional() });

/** `GET` of the same route — what the unlock dialog renders from. `price` null
 *  = free; `paidAvailableMicro` is PAID money only (promo can't buy an unlock). */
export const UnlockStateSchema = z.object({
  price: PriceViewSchema.nullable(),
  unlocked: z.boolean(),
  paidAvailableMicro: z.number(),
});
export type UnlockState = z.infer<typeof UnlockStateSchema>;

/** `GET /api/admin/users/[id]/unlocks` — one user's unlocks, newest first. */
export const AdminUserUnlocksSchema = z.object({
  unlocks: z.array(
    z.object({
      id: z.string(),
      publicId: z.string(),
      priceMicro: z.number(),
      createdAt: z.number(),
      revokedAt: z.number().nullable(),
      revokedReason: z.enum(UNLOCK_REVOKED_REASONS).nullable(),
    }),
  ),
});
export type AdminUserUnlocks = z.infer<typeof AdminUserUnlocksSchema>;

/** `PATCH /api/admin/community/characters/[id]` — every key optional, at least
 *  one present. Plain optionals (no `.partial()` over defaults — rule 4). For
 *  `priceMicro` and `sale`: absent = keep; `null` = make free / end the sale. */
export const CatalogPatchSchema = z
  .object({
    featured: z.boolean().optional(),
    priceMicro: PricePointSchema.nullable().optional(),
    sale: SaleInputSchema.nullable().optional(),
  })
  .refine((b) => b.featured !== undefined || b.priceMicro !== undefined || b.sale !== undefined, "Nothing to change.");

/** `GET` of the same route: what the admin's "Price & sale" dialog shows. */
export const CatalogPriceStateSchema = z.object({
  priceMicro: z.number().nullable(),
  salePriceMicro: z.number().nullable(),
  saleEndsAt: z.number().nullable(),
  pricedAt: z.number().nullable(),
  unlockCount: z.number(),
  revenueMicro: z.number(),
});
export type CatalogPriceState = z.infer<typeof CatalogPriceStateSchema>;

export const SALE_REFUSALS = ["sale_needs_price", "sale_not_lower", "sale_end_invalid", "sale_too_soon"] as const;
export type SaleRefusal = (typeof SALE_REFUSALS)[number];

/** May this sale START now? Pure, so the rule is unit-tested without a db.
 *  `lastSaleEndsAt` is the `sale_ends_at` column as stored — an ended sale
 *  keeps its timestamp exactly so this can read it. */
export function saleStartRefusal(args: {
  listPriceMicro: number | null;
  pricedAt: number | null;
  lastSaleEndsAt: number | null;
  sale: SaleInput;
  now: number;
}): SaleRefusal | null {
  const { listPriceMicro, pricedAt, lastSaleEndsAt, sale, now } = args;
  if (listPriceMicro == null) return "sale_needs_price";
  if (sale.priceMicro >= listPriceMicro) return "sale_not_lower";
  if (sale.endsAt <= now || sale.endsAt - now > MAX_SALE_MS) return "sale_end_invalid";
  const settledSince = Math.max(pricedAt ?? 0, lastSaleEndsAt ?? 0);
  if (now - settledSince < SALE_REFERENCE_WINDOW_MS) return "sale_too_soon";
  return null;
}

/** "$4.99" — prices are whole cents on the ladder, so two decimals always. */
export function formatPriceUsd(micro: number): string {
  return `$${(micro / MICRO_PER_USD).toFixed(2)}`;
}
