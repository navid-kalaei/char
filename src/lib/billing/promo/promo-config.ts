// Promo campaign config — the PURE half of the promo engine (no db import, so
// scripts/ts-register.mjs and client bundles can load it, mirroring timing.ts).
// One place for: the campaign kind/status closed sets, the per-kind zod config
// schemas (validated on every write AND read of promo_campaign.config), code
// normalization (the ONE normalizer used at insert, lookup, and disable), code
// generation, and the custom-code security policy.
//
// Security policy (design red-team): auto-generated codes are 12 chars of a
// 31-char alphabet (~59 bits) — unguessable at any rate limit. Custom (human)
// codes like SUMMER25 are public-by-design and guessable; their only real
// protection is the campaign budget cap, so their per-redemption grant is
// hard-capped at MAX_CUSTOM_CODE_GRANT_MICRO. Higher-value codes MUST be
// auto-generated.

import { z } from "zod";
import { assertNever } from "@/lib/utils";

/** Kinds an admin authors on /admin/promo (create form + POST). */
export const ADMIN_CAMPAIGN_KINDS = ["redemption_code", "topup_bonus"] as const;
export type AdminCampaignKind = (typeof ADMIN_CAMPAIGN_KINDS)[number];
/** System-owned SINGLETONS: the code seeds the one row (fixed id) and grants
 *  from it. An admin may pause/end/edit them, never create another. */
export const SYSTEM_CAMPAIGN_KINDS = ["studio_first_free", "signup_grant"] as const;
export const PROMO_CAMPAIGN_KINDS = [...ADMIN_CAMPAIGN_KINDS, ...SYSTEM_CAMPAIGN_KINDS] as const;
export type PromoCampaignKind = (typeof PROMO_CAMPAIGN_KINDS)[number];

/** What a grant is called on the user side (activePromoGrants, /api/promo/grants)
 *  AND in its ledger row's meta.kind: the campaign kind, except a code
 *  campaign's grant reads "promo_code". ONE declaration (fragility rule 11). */
export type PromoGrantKind = Exclude<PromoCampaignKind, "redemption_code"> | "promo_code";
export function promoGrantKind(kind: PromoCampaignKind): PromoGrantKind {
  return kind === "redemption_code" ? "promo_code" : kind;
}

export function isAdminCampaignKind(kind: PromoCampaignKind): kind is AdminCampaignKind {
  return (ADMIN_CAMPAIGN_KINDS as readonly string[]).includes(kind);
}

export const PROMO_CAMPAIGN_STATUSES = ["draft", "active", "paused", "ended"] as const;
export type PromoCampaignStatus = (typeof PROMO_CAMPAIGN_STATUSES)[number];

/** $100 ceiling on any single grant — a typo/insider guard, not a product limit. */
export const MAX_GRANT_MICRO = 100_000_000;
/** Custom (guessable) codes may grant at most $5 per redemption. */
export const MAX_CUSTOM_CODE_GRANT_MICRO = 5_000_000;
export const MIN_CUSTOM_CODE_LENGTH = 6;

export const RedemptionCodeConfigSchema = z
  .object({
    /** µUSD credited per redemption (snapshotted onto the redemption row). */
    amountMicro: z.number().int().positive().max(MAX_GRANT_MICRO),
    /** Grant expiry: unspent remainder is clawed back N days after redemption. */
    expiresDays: z.number().int().positive().max(3650).optional(),
  })
  .strict();
export type RedemptionCodeConfig = z.infer<typeof RedemptionCodeConfigSchema>;

export const TopupBonusConfigSchema = z
  .object({
    /** Top-ups below this get no bonus. */
    minTopupMicro: z.number().int().nonnegative().default(0),
    /** Exactly one of bonusPercent / bonusMicro (refined below). */
    bonusPercent: z.number().int().min(1).max(100).optional(),
    bonusMicro: z.number().int().positive().max(MAX_GRANT_MICRO).optional(),
    /** Clamp for percent bonuses. */
    maxBonusMicro: z.number().int().positive().max(MAX_GRANT_MICRO).optional(),
    /** false = first qualifying top-up only (per user, per campaign). */
    everyTopup: z.boolean().default(false),
    /** Total bonus µUSD one user may accumulate from this campaign. */
    perUserCapMicro: z.number().int().positive().optional(),
    expiresDays: z.number().int().positive().max(3650).optional(),
  })
  .strict()
  .refine((c) => (c.bonusPercent === undefined) !== (c.bonusMicro === undefined), {
    message: "exactly one of bonusPercent or bonusMicro is required",
  });
export type TopupBonusConfig = z.infer<typeof TopupBonusConfigSchema>;

/** The studio free-first-image grant (docs/architecture/studio.md,
 *  slice 5): system-triggered, not admin-authored — so its config carries
 *  nothing. The grant amount is computed LIVE from the standard tier's price
 *  at redemption time (never stored here), so it can never drift from a
 *  manually-maintained figure. */
export const StudioFirstFreeConfigSchema = z.object({}).strict();
export type StudioFirstFreeConfig = z.infer<typeof StudioFirstFreeConfigSchema>;

/** The flat welcome credit (docs/architecture/promotions.md): handed to anyone
 *  with a verified mailbox, so it is treated like a guessable code — the
 *  per-grant amount is capped at MAX_CUSTOM_CODE_GRANT_MICRO, and the grant
 *  ALWAYS expires (expiresDays is required, not optional). */
export const MAX_SIGNUP_GRANT_EXPIRES_DAYS = 365;
export const SignupGrantConfigSchema = z
  .object({
    amountMicro: z.number().int().positive().max(MAX_CUSTOM_CODE_GRANT_MICRO),
    expiresDays: z.number().int().positive().max(MAX_SIGNUP_GRANT_EXPIRES_DAYS),
  })
  .strict();
export type SignupGrantConfig = z.infer<typeof SignupGrantConfigSchema>;

export type PromoConfig =
  | { kind: "redemption_code"; config: RedemptionCodeConfig }
  | { kind: "topup_bonus"; config: TopupBonusConfig }
  | { kind: "studio_first_free"; config: StudioFirstFreeConfig }
  | { kind: "signup_grant"; config: SignupGrantConfig };

/** Parse a campaign's config for its kind. Throws ZodError on mismatch — a
 *  stored-config parse failure is a bug/tamper signal, never business-as-usual. */
export function parseCampaignConfig(kind: PromoCampaignKind, raw: unknown): PromoConfig {
  switch (kind) {
    case "redemption_code":
      return { kind, config: RedemptionCodeConfigSchema.parse(raw) };
    case "topup_bonus":
      return { kind, config: TopupBonusConfigSchema.parse(raw) };
    case "studio_first_free":
      return { kind, config: StudioFirstFreeConfigSchema.parse(raw) };
    case "signup_grant":
      return { kind, config: SignupGrantConfigSchema.parse(raw) };
    default:
      return assertNever(kind);
  }
}

// ── Codes ──────────────────────────────────────────────────────────────────

/** Uppercase twin of short-id's alphabet: A–Z minus I/L/O (confusable with
 *  1/1/0) + digits 2–9. 31 chars; length 12 ≈ 59 bits. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const GENERATED_CODE_LENGTH = 12;

/** The ONE normalizer (insert, lookup, disable): trim, drop spaces/dashes,
 *  uppercase, then shape-check. Returns null on anything unshapely so a
 *  malformed guess costs no query. */
export function normalizeCode(raw: string): string | null {
  const code = raw.trim().replace(/[\s-]+/g, "").toUpperCase();
  return /^[A-Z0-9]{4,32}$/.test(code) ? code : null;
}

export function newPromoCode(): string {
  const bytes = new Uint8Array(GENERATED_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = "";
  // 256 % 31 !== 0 — the tiny modulo bias is irrelevant at 59 bits of space.
  for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return code;
}

// ── Status machine ─────────────────────────────────────────────────────────

/** draft→active, active⇄paused, anything→ended (terminal). */
export function canTransition(from: PromoCampaignStatus, to: PromoCampaignStatus): boolean {
  if (from === to) return false;
  switch (to) {
    case "active":
      return from === "draft" || from === "paused";
    case "paused":
      return from === "active";
    case "ended":
      return true;
    case "draft":
      return false;
    default:
      return assertNever(to);
  }
}
