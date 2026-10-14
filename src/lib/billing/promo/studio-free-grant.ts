// The studio free-first-image grant (docs/architecture/studio.md,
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
import { promoDedupeKeys } from "@/lib/billing/promo/promo-identity";
import { PROMO_SOURCE } from "@/lib/billing/margin-sql";
import { tierPriceMicro } from "@/lib/studio/models";
import { reasoningOutputCap, resolveCatalogModel } from "@/lib/billing/char-catalog";
import { managedReserveMicro } from "@/lib/billing/cost-plus";
import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { TASK_DEFS } from "@/lib/prompts/tasks";

/** Fixed singleton id — there is exactly one of these campaigns, ever. */
const STUDIO_FREE_CAMPAIGN_ID = "studio-first-free";
const STUDIO_FREE_CAMPAIGN_KIND = "studio_first_free";

/**
 * On top of one standard-tier image's price, the grant carries the headroom the free
 * turn's studio_turn ASSISTANT task (user-metered like any wand task —
 * docs/architecture/studio.md) needs to clear its OWN wallet reserve on the same
 * balance, not just the eventual image. Even a minimal character sheet's studio_turn
 * reserve dwarfs a $0.0025 standard-tier image price, so without it the "free" first
 * turn would QUEUE instead of running live, which defeats the point.
 *
 * DERIVED from the very hold the executor takes (`managedReserveMicro` — the
 * cost-plus ceiling hold, task-executor.ts — on the same reasoning-stretched cap,
 * on the task's ACTIVE pin) rather than hand-measured: the hand-measured 5,000µ was
 * sized against a flat 600-token cap and silently stopped covering the turn the day
 * the cap learned to stretch for reasoning (audit F4); then this quoted the bare
 * `reserveMicro` while the executor had moved to the ×PRICE_CEILING_FACTOR cost-plus
 * hold (2026-09-06), and with a 1,200-token prompt estimate against real
 * studio_turn prompts of 2,200 median / 3,400 p95 tokens, every grant-only user's
 * "free" first turn QUEUED (caught by test:studio, 2026-10-11). The executor's seam
 * is the ONE hold formula; this file must call it, never `reserveMicro` directly
 * (guard: studio-free-grant.test.ts). A pin change at /admin/prompts, a cap edit, or
 * a new reserve multiplier moves the grant with it instead of quietly breaking the
 * promise on the room's CTA.
 *
 * The prompt estimate is the measured p95 of real studio_turn prompts (usage_event,
 * 48 turns, 2026-10-11: median 2,212, p95 3,436, max 3,505 — the system prompt
 * alone is ~1,200). An unusually long character sheet can still push the reserve
 * past the grant, in which case the turn gracefully queues — the same zero-balance
 * handling every turn already has.
 */
const STUDIO_TURN_PROMPT_TOKENS_EST = 3_500;
/** Used only when the catalog/prompt row can't be read — the pre-F4 measured value. */
const FREE_GRANT_TASK_HEADROOM_FALLBACK_MICRO = 5_000;

/** Exported for the studio suite, which funds a "can afford exactly one turn"
 *  wallet from THIS number rather than a hand-typed headroom that drifts. */
export async function freeGrantTaskHeadroomMicro(): Promise<number> {
  const def = TASK_DEFS.studio_turn;
  // The ACTIVE pin, not the code seed: studio_turn is repinnable without a deploy.
  const active = await getActivePrompt("studio_turn").catch(() => null);
  const model = await resolveCatalogModel(active?.model ?? def.model);
  if (!model) return FREE_GRANT_TASK_HEADROOM_FALLBACK_MICRO;
  return managedReserveMicro(
    model.price,
    STUDIO_TURN_PROMPT_TOKENS_EST,
    reasoningOutputCap(model, def.outputTokenCap),
  );
}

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
 * dedupe_key) unique index is the guard, dedupe_key = the person's promo
 * identity, promo-identity.ts).
 *
 * `eligible: false` covers every reason the CTA must not say "free": the
 * campaign was paused/ended by an admin, no standard-tier model is configured
 * (fails closed rather than guessing an amount), or the user already claimed
 * and spent their grant. All fail quietly — this must never throw or block
 * the studio room from loading.
 */
export async function ensureStudioFreeGrant(userId: string): Promise<{ eligible: boolean }> {
  // Once per PERSON (audit F7): keyed on the verified email, so a deleted and
  // recreated account finds the old grant. The legacy key is the pre-F7 userId.
  const keys = await promoDedupeKeys(userId);
  const existing = await db.execute<{ user_id: string; remaining_micro: string }>(
    sql`SELECT user_id, remaining_micro FROM promo_redemption
         WHERE campaign_id = ${STUDIO_FREE_CAMPAIGN_ID} AND dedupe_key IN (${keys.key}, ${keys.legacy})
         LIMIT 1`,
  );
  const prior = existing.rows[0];
  // Another account's unspent grant is not THIS account's credit.
  if (prior) return { eligible: prior.user_id === userId && Number(prior.remaining_micro) > 0 };

  const priceMicro = await tierPriceMicro("standard");
  if (priceMicro == null) return { eligible: false };
  const amountMicro = priceMicro + (await freeGrantTaskHeadroomMicro());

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
                    ${amountMicro}, ${amountMicro}, NULL, ${keys.key})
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
