// Human labels for wallet-ledger entries — ONE map for the user billing page
// AND the admin billing page (the admin had labels, the user page showed raw
// kinds; two lists would drift). Pure and client-safe, like payment-providers.
//
// Promo entries are NOT a ledger kind: a grant is (kind=credit, source=promo)
// and a reversal is (kind=adjustment, source=promo), discriminated by
// meta.kind — see billing-reserve-and-reasoning.md "The promo ledger contract".
// So the label keys off (source, meta.kind) first and falls back to kind.

import { PROMO_SOURCE } from "@/lib/billing/margin-sql";

const KIND_LABEL: Record<string, string> = {
  credit: "Top-up",
  debit: "Inference",
  refund: "Refund",
  chargeback: "Chargeback",
  adjustment: "Adjustment",
};

/** meta.kind values the promo engine writes (grants + reversals). */
const PROMO_META_KIND_LABEL: Record<string, string> = {
  promo_code: "Promo code",
  topup_bonus: "Top-up bonus",
  studio_first_free: "Free first image",
  promo_expiry: "Promo credit expired",
  promo_clawback: "Promo credit reversed",
};

/** Non-promo debits whose meta.kind names a product, not a model call — the
 *  billing page should say what was bought, not "Inference". */
const DEBIT_META_KIND_LABEL: Record<string, string> = {
  image_generation: "Image",
  creator_suggestion: "Character suggestion",
  creator_build: "Character build",
};

export function ledgerEntryLabel(entry: {
  kind: string;
  source?: string | null;
  meta?: Record<string, unknown> | null;
}): string {
  if (entry.source === PROMO_SOURCE) {
    const metaKind = entry.meta?.kind;
    if (typeof metaKind === "string") {
      const label = PROMO_META_KIND_LABEL[metaKind];
      if (label) return label;
    }
    // A promo row without a known meta.kind still reads as promo, not "Top-up".
    return entry.kind === "credit" ? "Promo credit" : "Promo adjustment";
  }
  const metaKind = entry.meta?.kind;
  if (entry.kind === "debit" && typeof metaKind === "string") {
    const label = DEBIT_META_KIND_LABEL[metaKind];
    if (label) return label;
  }
  const label = KIND_LABEL[entry.kind];
  if (label) return label;
  return entry.kind.charAt(0).toUpperCase() + entry.kind.slice(1);
}
