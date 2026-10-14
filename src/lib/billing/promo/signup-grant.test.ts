import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_CUSTOM_CODE_GRANT_MICRO,
  PROMO_CAMPAIGN_KINDS,
  SignupGrantConfigSchema,
  parseCampaignConfig,
} from "@/lib/billing/promo/promo-config";
import { promoCampaign } from "@/db/schema/billing";

vi.mock("@/db/index", () => ({ db: {} }));
const { SIGNUP_GRANT_SEED_CONFIG, SIGNUP_GRANT_SEED_BUDGET_MICRO } = await import(
  "@/lib/billing/promo/signup-grant"
);

describe("signup_grant config", () => {
  it("caps the amount like a guessable code ($5)", () => {
    expect(SignupGrantConfigSchema.safeParse({ amountMicro: MAX_CUSTOM_CODE_GRANT_MICRO, expiresDays: 14 }).success).toBe(true);
    expect(SignupGrantConfigSchema.safeParse({ amountMicro: MAX_CUSTOM_CODE_GRANT_MICRO + 1, expiresDays: 14 }).success).toBe(false);
  });
  it("requires an expiry (≤ 365 days)", () => {
    expect(SignupGrantConfigSchema.safeParse({ amountMicro: 1_000_000 }).success).toBe(false);
    expect(SignupGrantConfigSchema.safeParse({ amountMicro: 1_000_000, expiresDays: 366 }).success).toBe(false);
  });
  it("is strict: unknown keys are refused", () => {
    expect(SignupGrantConfigSchema.safeParse({ amountMicro: 1_000_000, expiresDays: 14, bonusPercent: 5 }).success).toBe(false);
  });
  it("parseCampaignConfig routes the kind to its schema", () => {
    expect(parseCampaignConfig("signup_grant", { amountMicro: 1_000_000, expiresDays: 14 }).kind).toBe("signup_grant");
    expect(() => parseCampaignConfig("signup_grant", {})).toThrow();
  });
});

describe("signup grant seed (drift guard)", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/billing/promo/signup-grant.ts"), "utf8");

  it("seeds $1.00 / 14 days / $200 budget, valid under its own schema", () => {
    expect(SIGNUP_GRANT_SEED_CONFIG).toEqual({ amountMicro: 1_000_000, expiresDays: 14 });
    expect(SignupGrantConfigSchema.safeParse(SIGNUP_GRANT_SEED_CONFIG).success).toBe(true);
    expect(SIGNUP_GRANT_SEED_BUDGET_MICRO).toBe(200_000_000);
  });

  it("the seed INSERT uses the named constants through the schema, never a bare literal", () => {
    const insert = /INSERT INTO promo_campaign[\s\S]*?ON CONFLICT \(id\) DO NOTHING/.exec(src)?.[0] ?? "";
    expect(insert).toContain("${SIGNUP_GRANT_SEED_BUDGET_MICRO}");
    expect(insert).not.toMatch(/\d{4,}|amountMicro|expiresDays/);
    expect(src).toMatch(/SignupGrantConfigSchema\.parse\(SIGNUP_GRANT_SEED_CONFIG\)/);
  });

  it("grants from the campaign's CURRENT config, never the seed", () => {
    const grant = src.slice(src.indexOf("async function grant("));
    expect(grant).not.toContain("SIGNUP_GRANT_SEED_CONFIG");
    expect(grant).toMatch(/SignupGrantConfigSchema\.parse\(camp\.rows\[0\]\?\.config\)/);
  });
});

describe("promo_campaign kind CHECK mirrors promo-config", () => {
  it("the Drizzle enum lists exactly PROMO_CAMPAIGN_KINDS", () => {
    expect([...promoCampaign.kind.enumValues].sort()).toEqual([...PROMO_CAMPAIGN_KINDS].sort());
  });
});
