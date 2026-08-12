import { describe, expect, it } from "vitest";
import {
  MAX_CUSTOM_CODE_GRANT_MICRO,
  MAX_GRANT_MICRO,
  MIN_CUSTOM_CODE_LENGTH,
  RedemptionCodeConfigSchema,
  StudioFirstFreeConfigSchema,
  TopupBonusConfigSchema,
  canTransition,
  newPromoCode,
  normalizeCode,
  parseCampaignConfig,
} from "@/lib/billing/promo/promo-config";

describe("normalizeCode", () => {
  it("is the one normalizer: trims, strips spaces/dashes, uppercases", () => {
    expect(normalizeCode("  sum-mer 25 ")).toBe("SUMMER25");
    expect(normalizeCode("abcd")).toBe("ABCD");
  });
  it("rejects unshapely input without throwing", () => {
    expect(normalizeCode("ab")).toBeNull(); // too short
    expect(normalizeCode("a".repeat(33))).toBeNull(); // too long
    expect(normalizeCode("naïve!")).toBeNull(); // non-alphanumeric survives stripping
    expect(normalizeCode("")).toBeNull();
  });
  it("round-trips generated codes unchanged", () => {
    const code = newPromoCode();
    expect(normalizeCode(code)).toBe(code);
  });
});

describe("newPromoCode", () => {
  it("emits 12 chars from the unambiguous alphabet (no I/L/O/0/1)", () => {
    for (let i = 0; i < 50; i++) {
      expect(newPromoCode()).toMatch(/^[A-HJ-KM-NP-Z2-9]{12}$/);
    }
  });
  it("does not collide across a small sample", () => {
    const seen = new Set(Array.from({ length: 1000 }, () => newPromoCode()));
    expect(seen.size).toBe(1000);
  });
});

describe("config schemas", () => {
  it("redemption_code: bounds the grant and rejects unknown keys", () => {
    expect(
      RedemptionCodeConfigSchema.safeParse({ amountMicro: 5_000_000, expiresDays: 30 }).success,
    ).toBe(true);
    expect(RedemptionCodeConfigSchema.safeParse({ amountMicro: MAX_GRANT_MICRO + 1 }).success).toBe(
      false,
    );
    expect(RedemptionCodeConfigSchema.safeParse({ amountMicro: 0 }).success).toBe(false);
    expect(
      RedemptionCodeConfigSchema.safeParse({ amountMicro: 1, surprise: true }).success,
    ).toBe(false);
  });
  it("topup_bonus: exactly one of bonusPercent / bonusMicro", () => {
    expect(TopupBonusConfigSchema.safeParse({ bonusPercent: 20 }).success).toBe(true);
    expect(TopupBonusConfigSchema.safeParse({ bonusMicro: 1_000_000 }).success).toBe(true);
    expect(
      TopupBonusConfigSchema.safeParse({ bonusPercent: 20, bonusMicro: 1_000_000 }).success,
    ).toBe(false);
    expect(TopupBonusConfigSchema.safeParse({}).success).toBe(false);
  });
  it("studio_first_free: no fields — the grant amount is computed live, never stored", () => {
    expect(StudioFirstFreeConfigSchema.safeParse({}).success).toBe(true);
    // .strict() — a stray field (e.g. a copy-pasted amountMicro) is a bug signal,
    // not silently ignored.
    expect(StudioFirstFreeConfigSchema.safeParse({ amountMicro: 1 }).success).toBe(false);
  });
  it("parseCampaignConfig dispatches by kind and throws on a stored-config mismatch", () => {
    const parsed = parseCampaignConfig("topup_bonus", { bonusPercent: 25, everyTopup: true });
    expect(parsed.kind).toBe("topup_bonus");
    expect(parseCampaignConfig("studio_first_free", {}).kind).toBe("studio_first_free");
    expect(() => parseCampaignConfig("redemption_code", { bonusPercent: 25 })).toThrow();
  });
});

describe("status machine", () => {
  it("allows draft→active, active⇄paused, any→ended; nothing re-enters draft", () => {
    expect(canTransition("draft", "active")).toBe(true);
    expect(canTransition("active", "paused")).toBe(true);
    expect(canTransition("paused", "active")).toBe(true);
    expect(canTransition("draft", "ended")).toBe(true);
    expect(canTransition("active", "ended")).toBe(true);
    expect(canTransition("paused", "draft")).toBe(false);
    expect(canTransition("ended", "active")).toBe(false);
    expect(canTransition("active", "active")).toBe(false);
  });
});

describe("security policy constants", () => {
  it("custom-code grants are capped well below the generated-code ceiling", () => {
    expect(MAX_CUSTOM_CODE_GRANT_MICRO).toBeLessThan(MAX_GRANT_MICRO);
    expect(MIN_CUSTOM_CODE_LENGTH).toBeGreaterThanOrEqual(6);
  });
});
