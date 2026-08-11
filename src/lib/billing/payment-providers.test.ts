import { describe, expect, it } from "vitest";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import {
  PAYMENT_PROVIDER_IDS,
  PAYMENT_PROVIDERS,
  PaymentProviderIdSchema,
} from "@/lib/billing/payment-providers";

// The registry is the ONE list of funding rails; several guarantees downstream
// lean on its shape. These tests pin the properties, not just today's values.

describe("payment-provider registry", () => {
  it("ids are unique", () => {
    expect(new Set(PAYMENT_PROVIDER_IDS).size).toBe(PAYMENT_PROVIDER_IDS.length);
  });

  it("every id is a safe sql/ledger token", () => {
    // topupsMicroSql (margin-sql.ts) splices ids into raw SQL, and every ledger
    // row's `source` column holds one — keep them boring lowercase identifiers.
    for (const id of PAYMENT_PROVIDER_IDS) {
      expect(id).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it("zod schema accepts exactly the registry ids", () => {
    for (const id of PAYMENT_PROVIDER_IDS) {
      expect(PaymentProviderIdSchema.safeParse(id).success).toBe(true);
    }
    expect(PaymentProviderIdSchema.safeParse("bogus").success).toBe(false);
    expect(PaymentProviderIdSchema.safeParse("admin").success).toBe(false); // ledger source, not a rail
    expect(PaymentProviderIdSchema.safeParse("promo").success).toBe(false); // ledger source, not a rail
  });

  it("never contains the promo ledger source", () => {
    // Promo grants are giveaways: a 'promo' rail would count them as real money
    // in (topupsMicroSql) and collide the ledger idempotency namespace.
    expect(PAYMENT_PROVIDER_IDS).not.toContain("promo");
  });

  it("every provider has sane top-up limits", () => {
    for (const id of PAYMENT_PROVIDER_IDS) {
      const p = PAYMENT_PROVIDERS[id];
      expect(p.label.length).toBeGreaterThan(0);
      expect(p.minTopupMicro).toBeGreaterThan(0);
      expect(p.maxTopupMicro).toBeGreaterThan(p.minTopupMicro);
    }
  });

  it("pins Stripe's audited limits ($2 min, $500 F5 fraud cap)", () => {
    // Drift guard for the F5 exposure cap — raise deliberately, not by accident.
    // Min lowered $10 → $2 for the Studio's dollar packs (owner, 2026-08-10).
    expect(PAYMENT_PROVIDERS.stripe.minTopupMicro).toBe(2 * MICRO_PER_USD);
    expect(PAYMENT_PROVIDERS.stripe.maxTopupMicro).toBe(500 * MICRO_PER_USD);
  });

  it("pins NOWPayments' limits ($15 fee floor, $500 consistency cap)", () => {
    // Min covers crypto's fixed network/processor fees; max is cross-rail
    // consistency, NOT fraud exposure (crypto has no chargebacks). Change
    // deliberately, with the registry comment.
    expect(PAYMENT_PROVIDERS.nowpayments.minTopupMicro).toBe(15 * MICRO_PER_USD);
    expect(PAYMENT_PROVIDERS.nowpayments.maxTopupMicro).toBe(500 * MICRO_PER_USD);
  });
});
