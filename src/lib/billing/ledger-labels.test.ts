// The ONE ledger label map, shared by the user billing page and the admin
// billing page. Promo entries are discriminated by (source, meta.kind), never
// by ledger kind — pin the mapping so the two pages can't drift apart again.

import { describe, expect, it } from "vitest";
import { ledgerEntryLabel } from "@/lib/billing/ledger-labels";

describe("ledgerEntryLabel", () => {
  it("labels promo rows by meta.kind under the promo source", () => {
    expect(ledgerEntryLabel({ kind: "credit", source: "promo", meta: { kind: "promo_code" } })).toBe("Promo code");
    expect(ledgerEntryLabel({ kind: "credit", source: "promo", meta: { kind: "topup_bonus" } })).toBe("Top-up bonus");
    expect(ledgerEntryLabel({ kind: "adjustment", source: "promo", meta: { kind: "promo_expiry" } })).toBe("Promo credit expired");
    expect(ledgerEntryLabel({ kind: "adjustment", source: "promo", meta: { kind: "promo_clawback" } })).toBe("Promo credit reversed");
  });

  it("keeps a promo row promo-flavored even without a known meta.kind", () => {
    expect(ledgerEntryLabel({ kind: "credit", source: "promo", meta: null })).toBe("Promo credit");
    expect(ledgerEntryLabel({ kind: "adjustment", source: "promo", meta: { kind: "??" } })).toBe("Promo adjustment");
  });

  it("labels non-promo kinds from the kind map, capitalizing unknowns", () => {
    expect(ledgerEntryLabel({ kind: "credit", source: "stripe", meta: { kind: "promo_code" } })).toBe("Top-up");
    expect(ledgerEntryLabel({ kind: "debit", source: null, meta: null })).toBe("Inference");
    expect(ledgerEntryLabel({ kind: "refund", source: "stripe" })).toBe("Refund");
    expect(ledgerEntryLabel({ kind: "chargeback", source: "stripe" })).toBe("Chargeback");
    expect(ledgerEntryLabel({ kind: "adjustment", source: "admin" })).toBe("Adjustment");
    expect(ledgerEntryLabel({ kind: "mystery", source: null })).toBe("Mystery");
  });
});
