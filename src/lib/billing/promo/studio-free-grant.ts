// The studio free-first-image grant (docs/roadmap/studio/architecture.md,
// slice 5 — Polish): a lazily-issued, one-time-per-user promo credit funding
// a new studio visitor's first turn. Rides the SAME campaign/redemption
// machinery as every other promo grant (promo.ts) — the guarded-UPDATE +
// ON CONFLICT shape below mirrors applyOneBonus there — so the grant shows in
// activePromoGrants(), participates in consumePromoRemaining's spend-first
// FIFO, and an admin can pause/end it via /admin/promo (the SAME
// campaign-status kill switch every other promo uses) without a deploy.
//
// The campaign row is a SINGLETON, auto-provisioned on first need (no admin
// setup step required) — same "seed absent-only" posture as prompt seeding
// and first-run connection seeding elsewhere in this app.

import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { credit } from "@/lib/billing/wallet";
import { PROMO_SOURCE } from "@/lib/billing/margin-sql";
import { tierPriceMicro } from "@/lib/studio/models";

/** Fixed singleton id — there is exactly one of these campaigns, ever. */
const STUDIO_FREE_CAMPAIGN_ID = "studio-first-free";
const STUDIO_FREE_CAMPAIGN_KIND = "studio_first_free";

/**
 * On top of one standard-tier image's price, the grant carries a small
 * headroom so the free turn's studio_turn ASSISTANT task (user-metered like
 * any wand task — docs/roadmap/studio/architecture.md) can clear its OWN
 * wallet reserve on the same balance, not just the eventual image. Measured
 * empirically: even a minimal character sheet's studio_turn reserve (~3,900µ
 * at char-prime pricing, 1.3x pad) already exceeds a $0.0025 standard-tier
 * image price — without this, the "free" first turn would usually QUEUE
 * instead of running live, which defeats the point. Sized to comfortably
 * clear a typical (not worst-case) character description; an unusually long
 * one can still push the reserve past the grant, in which case the turn
 * gracefully queues — the same zero-balance handling every turn already has.
 */
const FREE_GRANT_TASK_HEADROOM_MICRO = 5_000;

class GrantSkip extends Error {}

async function ensureStudioFreeCampaign(): Promise<void> {
  await db.execute(
    sql`INSERT INTO promo_campaign (id, name, kind, status, config, created_by)
        VALUES (${STUDIO_FREE_CAMPAIGN_ID}, 'Studio free first image', ${STUDIO_FREE_CAMPAIGN_KIND},
                'active', '{}'::jsonb, 'system')
        ON CONFLICT (id) DO NOTHING`,
  );
}

/**
 * Ensure the signed-in user has claimed their studio free-first-image grant
 * (claiming it if this is their first call) and report whether they currently
 * have an unspent one. Idempotent under concurrency — two simultaneous calls
 * for the same user produce exactly one redemption row (the (campaign_id,
 * dedupe_key) unique index is the guard, dedupe_key = userId).
 *
 * `eligible: false` covers every reason the CTA must not say "free": the
 * campaign was paused/ended by an admin, no standard-tier model is configured
 * (fails closed rather than guessing an amount), or the user already claimed
 * and spent their grant. All fail quietly — this must never throw or block
 * the studio room from loading.
 */
export async function ensureStudioFreeGrant(userId: string): Promise<{ eligible: boolean }> {
  const existing = await db.execute<{ remaining_micro: string }>(
    sql`SELECT remaining_micro FROM promo_redemption
         WHERE campaign_id = ${STUDIO_FREE_CAMPAIGN_ID} AND dedupe_key = ${userId}`,
  );
  const prior = existing.rows[0];
  if (prior) return { eligible: Number(prior.remaining_micro) > 0 };

  const priceMicro = await tierPriceMicro("standard");
  if (priceMicro == null) return { eligible: false };
  const amountMicro = priceMicro + FREE_GRANT_TASK_HEADROOM_MICRO;

  await ensureStudioFreeCampaign();

  const redemptionId = randomUUID();
  try {
    await db.transaction(async (tx) => {
      // Guarded UPDATE (applyOneBonus's shape): campaign must be active and,
      // if budgeted, under budget. An admin pausing/ending the campaign is a
      // complete, deploy-free kill switch for this grant.
      const camp = await tx.execute(
        sql`UPDATE promo_campaign
               SET granted_micro = granted_micro + ${amountMicro}, updated_at = now()
             WHERE id = ${STUDIO_FREE_CAMPAIGN_ID}
               AND kind = ${STUDIO_FREE_CAMPAIGN_KIND}
               AND status = 'active'
               AND (budget_micro IS NULL OR granted_micro + ${amountMicro} <= budget_micro)`,
      );
      if ((camp.rowCount ?? 0) === 0) throw new GrantSkip();

      const ins = await tx.execute(
        sql`INSERT INTO promo_redemption
              (id, campaign_id, code_id, user_id, amount_micro, remaining_micro, expires_at, dedupe_key)
            VALUES (${redemptionId}::uuid, ${STUDIO_FREE_CAMPAIGN_ID}, NULL, ${userId},
                    ${amountMicro}, ${amountMicro}, NULL, ${userId})
            ON CONFLICT (campaign_id, dedupe_key) DO NOTHING`,
      );
      if ((ins.rowCount ?? 0) === 0) throw new GrantSkip();
    });
  } catch (err) {
    if (err instanceof GrantSkip) return { eligible: false };
    throw err;
  }

  await credit({
    userId,
    amountMicro,
    source: PROMO_SOURCE,
    refId: redemptionId,
    meta: { campaignId: STUDIO_FREE_CAMPAIGN_ID, kind: "studio_first_free" },
  });
  return { eligible: true };
}
