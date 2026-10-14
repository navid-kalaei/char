// The flat welcome credit (docs/architecture/promotions.md): every new,
// email-verified, onboarded PERSON gets one expiring promo grant. Rides the
// same campaign/redemption machinery as the studio free-first grant
// (studio-free-grant.ts) — guarded campaign UPDATE + (campaign_id, dedupe_key)
// ON CONFLICT + credit() keyed on the redemption id — so it shows in
// activePromoGrants(), is spent first by the FIFO, is clawed back by the expiry
// sweep, and an admin pauses/edits it on /admin/promo without a deploy.
//
// Two triggers, because verification and onboarding happen in either order
// (Discord arrives pre-verified; REQUIRE_EMAIL_VERIFICATION=0 in dev): Better
// Auth's afterEmailVerification (auth.ts) and the two onboarding-completion
// routes (/api/onboarding, /api/community/handle). Each call is a no-op unless
// BOTH conditions hold, so whichever fires second grants.

import { randomUUID } from "crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { credit } from "@/lib/billing/wallet";
import { PROMO_SOURCE } from "@/lib/billing/margin-sql";
import { promoDedupeKeys } from "@/lib/billing/promo/promo-identity";
import {
  claimBudgetExhausted,
  postBudgetExhausted,
  type BudgetExhaustedFacts,
} from "@/lib/billing/promo/budget-alert";
import {
  SignupGrantConfigSchema,
  type PromoGrantKind,
  type SignupGrantConfig,
} from "@/lib/billing/promo/promo-config";

/** Fixed singleton id — there is exactly one of these campaigns, ever. */
export const SIGNUP_GRANT_CAMPAIGN_ID = "signup-grant";
const SIGNUP_GRANT_KIND = "signup_grant" satisfies PromoGrantKind;

/** What the singleton is SEEDED with (absent-only). After that the row is the
 *  truth: an admin edit on /admin/promo changes the next grant, never this. */
export const SIGNUP_GRANT_SEED_CONFIG: SignupGrantConfig = { amountMicro: 1_000_000, expiresDays: 14 };
/** Hard loss ceiling ($200). At the cap the grant stops (silently for users;
 *  ONE billing-Discord alert per budget value, budget-alert.ts) until an admin
 *  raises the budget. */
export const SIGNUP_GRANT_SEED_BUDGET_MICRO = 200_000_000;

const DAY_MS = 24 * 60 * 60 * 1000;

class GrantSkip extends Error {}

type TxOutcome =
  | { kind: "granted"; amountMicro: number }
  | { kind: "refused" }
  /** Refused for budget AND this call claimed the once-per-budget marker. */
  | { kind: "budget_alert"; facts: BudgetExhaustedFacts };

async function ensureSignupCampaign(): Promise<void> {
  // Parsed through the schema, so a seed that violates its own cap fails here.
  const config = JSON.stringify(SignupGrantConfigSchema.parse(SIGNUP_GRANT_SEED_CONFIG));
  await db.execute(
    sql`INSERT INTO promo_campaign (id, name, kind, status, config, budget_micro, created_by)
        VALUES (${SIGNUP_GRANT_CAMPAIGN_ID}, 'Welcome credit', ${SIGNUP_GRANT_KIND}, 'active',
                ${config}::jsonb, ${SIGNUP_GRANT_SEED_BUDGET_MICRO}, 'system')
        ON CONFLICT (id) DO NOTHING`,
  );
}

/**
 * Grant this user their one-time welcome credit if they are now eligible:
 * email verified AND onboarded (needsOnboarding false, not a minor) AND this
 * person — keyed on the verified-email HMAC (promo-identity.ts) — and this
 * account have never had it. Idempotent under concurrency: the campaign row
 * lock serializes callers, and the (campaign_id, dedupe_key) unique index is
 * the backstop. NEVER throws — a failure is reported and reads as not granted,
 * so it can never block verification or onboarding.
 */
export async function ensureSignupGrant(userId: string): Promise<{ granted: boolean }> {
  try {
    return await grant(userId);
  } catch (err) {
    void import("@/lib/report-error")
      .then((m) => m.reportError("billing.signup-grant", err, { userId }))
      .catch(() => {});
    return { granted: false };
  }
}

async function grant(userId: string): Promise<{ granted: boolean }> {
  const rows = await db
    .select({
      verified: user.emailVerified,
      birthdate: user.birthdate,
      gender: user.gender,
      handle: user.handle,
    })
    .from(user)
    .where(eq(user.id, userId));
  const row = rows[0];
  // Unverified is refused outright: promoDedupeKeys falls back to the userId
  // for it, which delete-and-re-signup would farm.
  if (!row || !row.verified || needsOnboarding(row) || isMinor(row)) return { granted: false };

  const keys = await promoDedupeKeys(userId);
  if (keys.key === keys.legacy) return { granted: false }; // no usable verified address
  // Also blocks THIS account by user_id: a change-email verification re-fires
  // the hook under a new address, i.e. a new dedupe key.
  const priorSql = sql`SELECT 1 FROM promo_redemption
                        WHERE campaign_id = ${SIGNUP_GRANT_CAMPAIGN_ID}
                          AND (dedupe_key IN (${keys.key}, ${keys.legacy}) OR user_id = ${userId})
                        LIMIT 1`;
  if (((await db.execute(priorSql)).rowCount ?? 0) > 0) return { granted: false };

  await ensureSignupCampaign();

  const redemptionId = randomUUID();
  let amountMicro: number;
  try {
    const outcome = await db.transaction(async (tx): Promise<TxOutcome> => {
      // Lock the campaign row first (lock order campaign → redemption, as in
      // promo.ts): the config read, the prior re-check and the budget bump are
      // then one serialized decision per campaign. The same locked read says
      // WHY a refusal happened — only a budget refusal alerts.
      const camp = await tx.execute<{
        config: unknown;
        name: string;
        open: boolean;
        budget_micro: string | null;
        granted_micro: string;
      }>(
        sql`SELECT config, name, budget_micro, granted_micro,
                   (kind = ${SIGNUP_GRANT_KIND} AND status = 'active'
                    AND (starts_at IS NULL OR starts_at <= now())
                    AND (ends_at IS NULL OR ends_at > now())) AS open
              FROM promo_campaign WHERE id = ${SIGNUP_GRANT_CAMPAIGN_ID} FOR UPDATE`,
      );
      const locked = camp.rows[0];
      // A stored config that no longer parses throws → reported, not granted.
      const config = SignupGrantConfigSchema.parse(camp.rows[0]?.config);
      const amount = config.amountMicro;

      if (((await tx.execute(priorSql)).rowCount ?? 0) > 0) return { kind: "refused" };

      // Guarded UPDATE: pausing/ending the campaign or hitting the budget is
      // the complete, deploy-free kill switch.
      const bumped = await tx.execute(
        sql`UPDATE promo_campaign
               SET granted_micro = granted_micro + ${amount}, updated_at = now()
             WHERE id = ${SIGNUP_GRANT_CAMPAIGN_ID}
               AND kind = ${SIGNUP_GRANT_KIND}
               AND status = 'active'
               AND (starts_at IS NULL OR starts_at <= now())
               AND (ends_at IS NULL OR ends_at > now())
               AND (budget_micro IS NULL OR granted_micro + ${amount} <= budget_micro)`,
      );
      if ((bumped.rowCount ?? 0) === 0) {
        // RETURN, never throw: a throw rolls back the marker with everything
        // else. Paused/ended/out-of-window refusals are not budget events.
        if (!locked?.open || locked.budget_micro === null) return { kind: "refused" };
        const facts = {
          campaignId: SIGNUP_GRANT_CAMPAIGN_ID,
          campaignName: locked.name,
          budgetMicro: Number(locked.budget_micro),
          grantedMicro: Number(locked.granted_micro),
          amountMicro: amount,
        };
        if (facts.grantedMicro + amount <= facts.budgetMicro) return { kind: "refused" };
        return (await claimBudgetExhausted(tx, facts)) ? { kind: "budget_alert", facts } : { kind: "refused" };
      }

      // Expiry from the CURRENT config, snapshotted onto the row — a later
      // admin edit never moves a grant already issued.
      const expires = new Date(Date.now() + config.expiresDays * DAY_MS).toISOString();
      const ins = await tx.execute(
        sql`INSERT INTO promo_redemption
              (id, campaign_id, code_id, user_id, amount_micro, remaining_micro, expires_at, dedupe_key)
            VALUES (${redemptionId}::uuid, ${SIGNUP_GRANT_CAMPAIGN_ID}, NULL, ${userId},
                    ${amount}, ${amount}, ${expires}, ${keys.key})
            ON CONFLICT (campaign_id, dedupe_key) DO NOTHING`,
      );
      // Throw (not return): the budget bump above must roll back with it.
      if ((ins.rowCount ?? 0) === 0) throw new GrantSkip();
      return { kind: "granted", amountMicro: amount };
    });
    if (outcome.kind === "budget_alert") postBudgetExhausted(outcome.facts); // after commit
    if (outcome.kind !== "granted") return { granted: false };
    amountMicro = outcome.amountMicro;
  } catch (err) {
    if (err instanceof GrantSkip) return { granted: false };
    throw err;
  }

  // Separate tx by design (credit takes the wallet row lock); a crash in the
  // gap is healed by sweepPromoGrants part (a).
  await credit({
    userId,
    amountMicro,
    source: PROMO_SOURCE,
    refId: redemptionId,
    meta: { campaignId: SIGNUP_GRANT_CAMPAIGN_ID, kind: SIGNUP_GRANT_KIND },
  });
  return { granted: true };
}
