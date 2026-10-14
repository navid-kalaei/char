// Promo engine — code redemption, top-up bonuses, and the backstop sweep.
// Provider-agnostic BY DESIGN (stripe-survival-plan.md): every campaign
// mechanic lives in our ledger, so promotions survive losing any payment
// provider and behave identically on every rail.
//
// Money contract (design invariants — see the plan in the billing doc §9):
// - Every grant is a wallet credit with source = PROMO_SOURCE and
//   ref_id = promo_redemption.id → the ledger's (source, ref_id) unique key is
//   the exactly-once guard, and ONE anti-join finds any redemption whose credit
//   never landed (sweep part a).
// - The grant amount is SNAPSHOTTED onto promo_redemption.amount_micro; credits
//   and sweeps read that column, never the (mutable) campaign config.
// - Caps are guarded UPDATEs whose WHERE folds status+window+kind+budget; a
//   0-rowcount aborts the whole transaction. Lock order is campaign → code
//   everywhere, so concurrent redeems serialize on the campaign row and cannot
//   deadlock.
// - applyTopupBonus NEVER throws: it runs inside the money webhooks, and a
//   promo bug must never 500 a provider's settled-payment delivery.

import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db } from "@/db/index";
import { credit, expirePromoGrant } from "@/lib/billing/wallet";
import { PROMO_SOURCE } from "@/lib/billing/margin-sql";
import { PAYMENT_PROVIDER_IDS, type PaymentProviderId } from "@/lib/billing/payment-providers";
import { promoDedupeKeys } from "@/lib/billing/promo/promo-identity";
import {
  normalizeCode,
  parseCampaignConfig,
  promoGrantKind,
  TopupBonusConfigSchema,
  type PromoCampaignKind,
  type PromoGrantKind,
  type TopupBonusConfig,
} from "@/lib/billing/promo/promo-config";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Sweep part (b) re-checks provider credits this recent for missed bonuses. */
const BONUS_RECHECK_HOURS = 48;

/** Expected redeem failures — thrown inside the tx to roll back counter bumps,
 * mapped to the result union at the boundary. Anything else rethrows.
 * Explicit field, not a constructor parameter property — this module is also
 * loaded by the strip-only script loader (scripts/ts-register.mjs). */
class RedeemAbort extends Error {
  readonly reason: "invalid_code" | "already_redeemed";
  constructor(reason: "invalid_code" | "already_redeemed") {
    super(`promo redeem aborted: ${reason}`);
    this.reason = reason;
  }
}

export type RedeemResult =
  | { ok: true; amountMicro: number; balanceMicro: number }
  | { ok: false; reason: "invalid_code" | "already_redeemed" };

function grantExpiry(expiresDays: number | undefined): string | null {
  return expiresDays ? new Date(Date.now() + expiresDays * DAY_MS).toISOString() : null;
}

/** Never throws; a promo alert must not break a money path. */
function alertPromo(scope: string, detail: Record<string, unknown>): void {
  void import("@/lib/report-error")
    .then((m) => m.alertPaymentAnomaly(scope, detail))
    .catch(() => {});
}

/**
 * Redeem a code for the signed-in user. The caller (route) owns auth, the
 * verified-email gate, and rate limiting; this owns correctness under
 * concurrency. All failure modes except "you already redeemed it" collapse to
 * `invalid_code` — the route's uniform error is anti-enumeration by design.
 */
export async function redeemCode(userId: string, rawCode: string): Promise<RedeemResult> {
  const code = normalizeCode(rawCode);
  if (!code) return { ok: false, reason: "invalid_code" };

  // Resolve outside the tx; the guarded UPDATEs re-check everything live.
  const { rows } = await db.execute<{
    code_id: string;
    campaign_id: string;
    kind: string;
    config: Record<string, unknown>;
  }>(
    sql`SELECT c.id AS code_id, c.campaign_id, camp.kind, camp.config
          FROM promo_code c
          JOIN promo_campaign camp ON camp.id = c.campaign_id
         WHERE c.code = ${code}`
  );
  const found = rows[0];
  if (!found || found.kind !== "redemption_code") return { ok: false, reason: "invalid_code" };

  let amountMicro: number;
  let expiresAt: string | null;
  try {
    const parsed = parseCampaignConfig("redemption_code", found.config);
    if (parsed.kind !== "redemption_code") return { ok: false, reason: "invalid_code" };
    amountMicro = parsed.config.amountMicro;
    expiresAt = grantExpiry(parsed.config.expiresDays);
  } catch (err) {
    // A stored config that no longer parses is a bug/tamper signal — fail the
    // redemption CLOSED and page a human; never guess an amount.
    alertPromo("promo-config-invalid", {
      campaignId: found.campaign_id,
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reason: "invalid_code" };
  }

  // Once per PERSON, not per account (audit F7): keyed on the verified email.
  const keys = await promoDedupeKeys(userId);
  const redemptionId = randomUUID();
  try {
    await db.transaction(async (tx) => {
      // (a) Campaign first — the single serialization point (lock order
      // campaign → code). Status, window, kind, and budget are all re-checked
      // HERE, atomically, so a pause/edit between the read above and this
      // UPDATE cannot leak a grant.
      const camp = await tx.execute(
        sql`UPDATE promo_campaign
               SET granted_micro = granted_micro + ${amountMicro}, updated_at = now()
             WHERE id = ${found.campaign_id}
               AND kind = 'redemption_code'
               AND status = 'active'
               AND (starts_at IS NULL OR starts_at <= now())
               AND (ends_at IS NULL OR ends_at > now())
               AND (budget_micro IS NULL OR granted_micro + ${amountMicro} <= budget_micro)`
      );
      if ((camp.rowCount ?? 0) === 0) throw new RedeemAbort("invalid_code");

      // (b) Code guard — disabled/expired/exhausted. The row lock taken by this
      // UPDATE serializes last-slot races; the loser re-evaluates the WHERE
      // against the winner's committed row and matches 0 rows.
      const codeRow = await tx.execute(
        sql`UPDATE promo_code SET redeemed_count = redeemed_count + 1
             WHERE id = ${found.code_id}
               AND NOT disabled
               AND (expires_at IS NULL OR expires_at > now())
               AND (max_redemptions IS NULL OR redeemed_count < max_redemptions)`
      );
      if ((codeRow.rowCount ?? 0) === 0) throw new RedeemAbort("invalid_code");

      // (c) Once per person per campaign — the INSERT is the check; a conflict
      // rolls back both counter bumps above. A pre-F7 row keyed on this userId
      // blocks too (serialized by the campaign row lock taken in (a)).
      const legacy = await tx.execute(
        sql`SELECT 1 FROM promo_redemption
             WHERE campaign_id = ${found.campaign_id} AND dedupe_key = ${keys.legacy} LIMIT 1`
      );
      if ((legacy.rowCount ?? 0) > 0) throw new RedeemAbort("already_redeemed");
      const ins = await tx.execute(
        sql`INSERT INTO promo_redemption
              (id, campaign_id, code_id, user_id, amount_micro, remaining_micro, expires_at, dedupe_key)
            VALUES (${redemptionId}::uuid, ${found.campaign_id}, ${found.code_id}, ${userId},
                    ${amountMicro}, ${amountMicro}, ${expiresAt}, ${keys.key})
            ON CONFLICT (campaign_id, dedupe_key) DO NOTHING`
      );
      if ((ins.rowCount ?? 0) === 0) throw new RedeemAbort("already_redeemed");
    });
  } catch (err) {
    if (err instanceof RedeemAbort) {
      if (err.reason === "already_redeemed") {
        // Anti-enumeration: the once-per-campaign conflict fires for ANY code
        // of a campaign the user already redeemed — answering "already
        // redeemed" for a code they never entered would be an existence
        // oracle for sibling codes (guess strings, learn which are valid).
        // Only the exact code they proved by redeeming gets the 409;
        // everything else stays the uniform invalid_code.
        const prior = await db.execute<{ code_id: string | null }>(
          sql`SELECT code_id FROM promo_redemption
               WHERE campaign_id = ${found.campaign_id} AND dedupe_key IN (${keys.key}, ${keys.legacy})
               LIMIT 1`
        );
        if (prior.rows[0]?.code_id !== found.code_id) {
          return { ok: false, reason: "invalid_code" };
        }
      }
      return { ok: false, reason: err.reason };
    }
    throw err;
  }

  // Separate tx by design (credit takes the wallet row lock). If we die in the
  // gap, sweep part (a) lands the money within one reconcile tick.
  const res = await credit({
    userId,
    amountMicro,
    source: PROMO_SOURCE,
    refId: redemptionId,
    meta: { campaignId: found.campaign_id, codeId: found.code_id, kind: "promo_code" },
  });
  return { ok: true, amountMicro, balanceMicro: res.balanceMicro };
}

// ── User-facing reads (billing page) ────────────────────────────────────────

export interface UserPromoGrant {
  id: string;
  kind: PromoGrantKind;
  amountMicro: number;
  remainingMicro: number;
  expiresAt: string | null;
  createdAt: string;
}

/** The signed-in user's LIVE promo grants (unspent remainder, unexpired),
 * soonest expiry first, for the billing page's promo-credit display. Scoped by
 * userId; served by the (user_id, expires_at) index. Reads the campaign's real
 * `kind` column rather than guessing from `code_id` nullness — that guess
 * (null ⇒ topup_bonus) only worked while topup_bonus was the sole
 * code-less kind; studio_first_free is a second one. */
export async function activePromoGrants(userId: string): Promise<UserPromoGrant[]> {
  const { rows } = await db.execute<{
    id: string;
    code_id: string | null;
    campaign_kind: PromoCampaignKind;
    amount_micro: string;
    remaining_micro: string;
    expires_at: string | null;
    created_at: string;
  }>(
    sql`SELECT r.id, r.code_id, camp.kind AS campaign_kind, r.amount_micro, r.remaining_micro,
               r.expires_at, r.created_at
          FROM promo_redemption r
          JOIN promo_campaign camp ON camp.id = r.campaign_id
         WHERE r.user_id = ${userId}
           AND r.remaining_micro > 0
           AND (r.expires_at IS NULL OR r.expires_at > now())
         ORDER BY r.expires_at ASC NULLS LAST, r.created_at DESC`
  );
  return rows.map((r) => ({
    id: r.id,
    kind: promoGrantKind(r.campaign_kind),
    amountMicro: Number(r.amount_micro),
    remainingMicro: Number(r.remaining_micro),
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }));
}

export interface BonusOffer {
  name: string;
  minTopupMicro: number;
  bonusPercent?: number;
  bonusMicro?: number;
  maxBonusMicro?: number;
  everyTopup: boolean;
  expiresDays?: number;
  endsAt: string | null;
}

/** Display-safe projection of the LIVE topup_bonus campaigns for the funding
 * page ("Top up $10+ → +20% bonus"). Same liveness WHERE as applyTopupBonus.
 * A config that no longer parses is SKIPPED — the display fails closed; the
 * money path raises promo-config-invalid separately. Only the fields a user
 * may see leave this function: id, budget, granted, and per-user caps are
 * internals and never cross this boundary. */
export async function activeBonusOffers(): Promise<BonusOffer[]> {
  const { rows } = await db.execute<{
    name: string;
    config: Record<string, unknown>;
    ends_at: string | null;
  }>(
    sql`SELECT name, config, ends_at FROM promo_campaign
         WHERE kind = 'topup_bonus' AND status = 'active'
           AND (starts_at IS NULL OR starts_at <= now())
           AND (ends_at IS NULL OR ends_at > now())
         ORDER BY created_at ASC`
  );
  const offers: BonusOffer[] = [];
  for (const row of rows) {
    const parsed = TopupBonusConfigSchema.safeParse(row.config);
    if (!parsed.success) continue;
    const c = parsed.data;
    offers.push({
      name: row.name,
      minTopupMicro: c.minTopupMicro,
      ...(c.bonusPercent !== undefined ? { bonusPercent: c.bonusPercent } : {}),
      ...(c.bonusMicro !== undefined ? { bonusMicro: c.bonusMicro } : {}),
      ...(c.maxBonusMicro !== undefined ? { maxBonusMicro: c.maxBonusMicro } : {}),
      everyTopup: c.everyTopup,
      ...(c.expiresDays !== undefined ? { expiresDays: c.expiresDays } : {}),
      endsAt: row.ends_at,
    });
  }
  return offers;
}

// ── Top-up bonuses ──────────────────────────────────────────────────────────

type BonusCampaignRow = {
  id: string;
  config: Record<string, unknown>;
  created_at: string;
};

function computeBonusMicro(config: TopupBonusConfig, topupMicro: number): number {
  if (topupMicro < config.minTopupMicro) return 0;
  const raw =
    config.bonusMicro ?? Math.floor((topupMicro * (config.bonusPercent ?? 0)) / 100);
  const clamped = config.maxBonusMicro ? Math.min(raw, config.maxBonusMicro) : raw;
  return Math.max(0, clamped);
}

class BonusSkip extends Error {}

/**
 * Evaluate active topup_bonus campaigns for one settled top-up and credit any
 * bonus. Called by BOTH rails on EVERY settled event, regardless of whether the
 * base credit was a replay — the dedupe key `topup:<provider>:<topupKey>` makes
 * this idempotent per top-up, and running on redeliveries is what heals a bonus
 * lost to a crash. NEVER throws (a promo bug must not 500 a money webhook).
 *
 * `providerTxRef` (Stripe: the payment_intent id) is recorded in the bonus
 * ledger meta so the refund/dispute handlers can find the bonus to claw back.
 */
export async function applyTopupBonus(args: {
  userId: string;
  provider: PaymentProviderId;
  topupKey: string;
  topupMicro: number;
  providerTxRef?: string | null;
  /** When the top-up actually settled (ISO). The settle-time webhook path
   * omits it (= now); the backstop sweep passes the ledger row's created_at so
   * a re-evaluated OLD top-up can't earn from a campaign younger than itself. */
  topupAt?: string | null;
}): Promise<{ grantedMicro: number }> {
  try {
    const { rows: campaigns } = await db.execute<BonusCampaignRow>(
      sql`SELECT id, config, created_at FROM promo_campaign
           WHERE kind = 'topup_bonus' AND status = 'active'
             AND (starts_at IS NULL OR starts_at <= now())
             AND (ends_at IS NULL OR ends_at > now())`
    );
    let grantedMicro = 0;
    for (const campaign of campaigns) {
      grantedMicro += await applyOneBonus(campaign, args);
    }
    return { grantedMicro };
  } catch (err) {
    alertPromo("promo-bonus-failed", {
      userId: args.userId,
      provider: args.provider,
      topupKey: args.topupKey,
      error: err instanceof Error ? err.message : String(err),
    });
    return { grantedMicro: 0 };
  }
}

async function applyOneBonus(
  campaign: BonusCampaignRow,
  args: { userId: string; provider: PaymentProviderId; topupKey: string; topupMicro: number; providerTxRef?: string | null; topupAt?: string | null }
): Promise<number> {
  // A campaign cannot have "missed" a top-up that predates the campaign
  // itself. Without this, ACTIVATING a bonus campaign made the backstop sweep
  // retroactively grant bonuses for up to BONUS_RECHECK_HOURS of PAST top-ups
  // (observed live) — silent marketing spend nobody asked for, unbounded when
  // the campaign has no budget cap.
  if (args.topupAt) {
    const topupMs = new Date(args.topupAt).getTime();
    if (Number.isFinite(topupMs) && topupMs < new Date(campaign.created_at).getTime()) {
      return 0;
    }
  }
  let config: TopupBonusConfig;
  try {
    const parsed = parseCampaignConfig("topup_bonus", campaign.config);
    if (parsed.kind !== "topup_bonus") return 0;
    config = parsed.config;
  } catch (err) {
    alertPromo("promo-config-invalid", {
      campaignId: campaign.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }
  const bonusMicro = computeBonusMicro(config, args.topupMicro);
  if (bonusMicro <= 0) return 0;

  const redemptionId = randomUUID();
  // Every-top-up campaigns dedupe per top-up. A first-top-up campaign dedupes
  // per PERSON (audit F7), so a deleted-and-recreated account can't earn it
  // again; a redelivered top-up conflicts on the same key, so it stays
  // idempotent. ponytail: perUserCapMicro on every-top-up campaigns is still
  // per account — each such bonus needs a real top-up, and a refund claws it.
  const dedupeKey = config.everyTopup
    ? `topup:${args.provider}:${args.topupKey}`
    : (await promoDedupeKeys(args.userId)).key;
  try {
    await db.transaction(async (tx) => {
      // Budget + liveness, atomically — the campaign row lock also serializes
      // the per-user checks below against concurrent settles.
      const camp = await tx.execute(
        sql`UPDATE promo_campaign
               SET granted_micro = granted_micro + ${bonusMicro}, updated_at = now()
             WHERE id = ${campaign.id}
               AND kind = 'topup_bonus'
               AND status = 'active'
               AND (starts_at IS NULL OR starts_at <= now())
               AND (ends_at IS NULL OR ends_at > now())
               AND (budget_micro IS NULL OR granted_micro + ${bonusMicro} <= budget_micro)`
      );
      if ((camp.rowCount ?? 0) === 0) throw new BonusSkip();

      // Per-user rules, serialized by the campaign row lock (READ COMMITTED:
      // these statements take fresh snapshots after the lock, so they see a
      // concurrent winner's committed rows).
      if (!config.everyTopup) {
        // user_id catches this account's pre-F7 bonus (keyed per top-up); the
        // identity key on the INSERT below catches every other account of the
        // same person. ponytail: a pre-F7 first-top-up bonus on a DELETED
        // account can't be linked to the person (none ran before F7).
        const prior = await tx.execute(
          sql`SELECT 1 FROM promo_redemption
               WHERE campaign_id = ${campaign.id} AND user_id = ${args.userId} LIMIT 1`
        );
        if ((prior.rowCount ?? 0) > 0) throw new BonusSkip();
      }
      if (config.perUserCapMicro !== undefined) {
        const { rows } = await tx.execute<{ total: string }>(
          sql`SELECT COALESCE(SUM(amount_micro), 0) AS total FROM promo_redemption
               WHERE campaign_id = ${campaign.id} AND user_id = ${args.userId}`
        );
        const total = Number(rows[0]?.total ?? 0);
        // No partial grants: over-cap refuses the WHOLE bonus.
        if (total + bonusMicro > config.perUserCapMicro) throw new BonusSkip();
      }

      const ins = await tx.execute(
        sql`INSERT INTO promo_redemption
              (id, campaign_id, code_id, user_id, amount_micro, remaining_micro, expires_at, dedupe_key)
            VALUES (${redemptionId}::uuid, ${campaign.id}, NULL, ${args.userId},
                    ${bonusMicro}, ${bonusMicro}, ${grantExpiry(config.expiresDays)}, ${dedupeKey})
            ON CONFLICT (campaign_id, dedupe_key) DO NOTHING`
      );
      // Conflict = this top-up already got its bonus (webhook redelivery).
      if ((ins.rowCount ?? 0) === 0) throw new BonusSkip();
    });
  } catch (err) {
    if (err instanceof BonusSkip) return 0;
    throw err;
  }

  await credit({
    userId: args.userId,
    amountMicro: bonusMicro,
    source: PROMO_SOURCE,
    refId: redemptionId,
    meta: {
      campaignId: campaign.id,
      kind: "topup_bonus",
      provider: args.provider,
      topupKey: args.topupKey,
      ...(args.providerTxRef ? { providerTxRef: args.providerTxRef } : {}),
    },
  });
  return bonusMicro;
}

/** Find ALL bonus redemptions funded by one provider transaction (Stripe: the
 * payment_intent on the disputed/refunded charge) so refund/dispute handlers
 * can claw back every one. Plural because campaigns STACK — one top-up can
 * fund a bonus per active campaign, and a LIMIT 1 here let a refunded user
 * keep every stacked bonus but the first. Reads the bonus ledger rows' meta —
 * the ONE place the provider tx ref was recorded at grant time. */
export async function bonusRedemptionsForProviderTx(
  provider: PaymentProviderId,
  providerTxRef: string
): Promise<{ redemptionId: string; userId: string }[]> {
  const { rows } = await db.execute<{ ref_id: string; user_id: string }>(
    sql`SELECT ref_id, user_id FROM wallet_ledger
         WHERE source = ${PROMO_SOURCE}
           AND amount_micro > 0
           AND meta->>'kind' = 'topup_bonus'
           AND meta->>'provider' = ${provider}
           AND meta->>'providerTxRef' = ${providerTxRef}`
  );
  return rows.map((row) => ({ redemptionId: row.ref_id, userId: row.user_id }));
}

// ── Backstop sweep (rides the 5-min reconcile loop) ─────────────────────────

export interface PromoSweepReport {
  recredited: number;
  bonusChecked: number;
  expired: number;
}

/**
 * Three idempotent backstops:
 * (a) land any redemption whose ledger credit never happened (crash in the gap
 *     between the redemption tx and credit()) — the ledger (source, ref_id) key
 *     makes a race with a late inline credit apply-at-most-once;
 * (b) re-evaluate recent provider top-up credits for missed bonuses (only while
 *     a topup_bonus campaign is active) — heals a bonus lost BEFORE its
 *     redemption row existed;
 * (c) expire promo grants whose window lapsed (wallet.expirePromoGrant claws
 *     back the unspent remainder, capped at the current balance).
 */
export async function sweepPromoGrants(
  opts: { olderThanMinutes?: number; limit?: number } = {}
): Promise<PromoSweepReport> {
  const olderThanMinutes = opts.olderThanMinutes ?? 2;
  const limit = opts.limit ?? 200;

  // (a) redemption rows with no ledger row.
  const missing = await db.execute<{
    id: string;
    campaign_id: string;
    code_id: string | null;
    campaign_kind: PromoCampaignKind;
    user_id: string;
    amount_micro: string;
  }>(
    sql`SELECT r.id, r.campaign_id, r.code_id, camp.kind AS campaign_kind, r.user_id, r.amount_micro
          FROM promo_redemption r
          JOIN promo_campaign camp ON camp.id = r.campaign_id
         WHERE r.created_at < now() - make_interval(mins => ${olderThanMinutes})
           AND NOT EXISTS (
             SELECT 1 FROM wallet_ledger l
              WHERE l.source = ${PROMO_SOURCE} AND l.ref_id = r.id::text
           )
         ORDER BY r.created_at ASC
         LIMIT ${limit}`
  );
  let recredited = 0;
  for (const row of missing.rows) {
    const res = await credit({
      userId: row.user_id,
      amountMicro: Number(row.amount_micro),
      source: PROMO_SOURCE,
      refId: row.id,
      meta: {
        campaignId: row.campaign_id,
        ...(row.code_id ? { codeId: row.code_id } : {}),
        // The campaign's real kind — `code_id ? code : bonus` mislabelled every
        // recovered studio/welcome grant as a top-up bonus.
        kind: promoGrantKind(row.campaign_kind),
        recovered: true,
      },
    });
    if (res.applied) recredited += 1;
  }

  // (b) recent provider credits with an active bonus campaign but no bonus row.
  let bonusChecked = 0;
  const { rows: activeBonus } = await db.execute<{ n: string }>(
    sql`SELECT COUNT(*) AS n FROM promo_campaign
         WHERE kind = 'topup_bonus' AND status = 'active'
           AND (starts_at IS NULL OR starts_at <= now())
           AND (ends_at IS NULL OR ends_at > now())`
  );
  if (Number(activeBonus[0]?.n ?? 0) > 0) {
    const providerList = PAYMENT_PROVIDER_IDS.map((id) => `'${id}'`).join(",");
    const credits = await db.execute<{
      user_id: string;
      source: string;
      amount_micro: string;
      meta: Record<string, unknown> | null;
      created_at: string;
    }>(
      sql`SELECT user_id, source, amount_micro, meta, created_at FROM wallet_ledger
           WHERE kind = 'credit'
             AND source IN (${sql.raw(providerList)})
             AND created_at > now() - make_interval(hours => ${BONUS_RECHECK_HOURS})
           ORDER BY created_at ASC
           LIMIT ${limit}`
    );
    for (const row of credits.rows) {
      const meta = row.meta ?? {};
      const topupKey =
        typeof meta.sessionId === "string"
          ? meta.sessionId
          : typeof meta.paymentId === "string"
            ? meta.paymentId
            : null;
      if (!topupKey) continue;
      bonusChecked += 1;
      // Idempotent per top-up via the dedupe key; providerTxRef is unknown here
      // (recovered path) — the clawback lookup falls back to nothing, accepted.
      await applyTopupBonus({
        userId: row.user_id,
        provider: row.source as PaymentProviderId,
        topupKey,
        topupMicro: Number(row.amount_micro),
        topupAt: row.created_at,
      });
    }
  }

  // (c) lapsed grants.
  const lapsed = await db.execute<{ id: string; user_id: string }>(
    sql`SELECT id, user_id FROM promo_redemption
         WHERE remaining_micro > 0
           AND expires_at IS NOT NULL AND expires_at <= now()
         ORDER BY expires_at ASC
         LIMIT ${limit}`
  );
  let expired = 0;
  for (const row of lapsed.rows) {
    const res = await expirePromoGrant({ userId: row.user_id, redemptionId: row.id });
    if (res.applied) expired += 1;
  }

  return { recredited, bonusChecked, expired };
}
