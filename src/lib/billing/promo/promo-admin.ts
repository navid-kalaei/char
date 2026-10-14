// Admin operations for promo campaigns/codes — called by the /api/admin/promo
// routes (withAdmin-gated) and directly by the DB test suite. Every mutation
// writes an append-only promo_audit row in the SAME transaction, so a campaign
// that granted money always has a who/what/when trail.
//
// Expected failures return a discriminated result (the routes map them to
// status codes); only genuine bugs throw.

import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db } from "@/db/index";
import { newPublicId } from "@/lib/short-id";
import { assertNever } from "@/lib/utils";
import {
  MAX_CUSTOM_CODE_GRANT_MICRO,
  MIN_CUSTOM_CODE_LENGTH,
  RedemptionCodeConfigSchema,
  canTransition,
  isAdminCampaignKind,
  newPromoCode,
  normalizeCode,
  parseCampaignConfig,
  type PromoCampaignKind,
  type PromoCampaignStatus,
} from "@/lib/billing/promo/promo-config";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type AdminPromoError =
  | "not_found"
  | "invalid_config"
  | "invalid_transition"
  | "wrong_kind"
  | "budget_below_granted"
  | "code_taken"
  | "code_invalid"
  | "custom_code_too_valuable";

type Result<T> = ({ ok: true } & T) | { ok: false; error: AdminPromoError };

/** Expected admin errors → HTTP status, shared by the admin promo routes
 * (route files may only export handlers, so the mapping lives here). */
export function adminPromoErrorStatus(error: AdminPromoError): number {
  switch (error) {
    case "not_found":
      return 404;
    case "code_taken":
      return 409;
    case "invalid_config":
    case "invalid_transition":
    case "wrong_kind":
    case "budget_below_granted":
    case "code_invalid":
    case "custom_code_too_valuable":
      return 400;
    default:
      return assertNever(error);
  }
}

async function writeAudit(
  tx: Tx,
  campaignId: string,
  actor: string,
  action: string,
  detail: Record<string, unknown>
): Promise<void> {
  await tx.execute(
    sql`INSERT INTO promo_audit (id, campaign_id, actor, action, detail)
        VALUES (${randomUUID()}::uuid, ${campaignId}, ${actor}, ${action}, ${JSON.stringify(detail)}::jsonb)`
  );
}

export interface CampaignRow {
  id: string;
  name: string;
  kind: PromoCampaignKind;
  status: PromoCampaignStatus;
  startsAt: string | null;
  endsAt: string | null;
  config: Record<string, unknown>;
  budgetMicro: number | null;
  grantedMicro: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  redemptions: number;
  uniqueUsers: number;
  outstandingMicro: number;
  codes: number;
}

export async function createCampaign(
  adminUserId: string,
  input: {
    name: string;
    kind: PromoCampaignKind;
    config: unknown;
    budgetMicro?: number | null;
    startsAt?: string | null;
    endsAt?: string | null;
  }
): Promise<Result<{ id: string }>> {
  // System singletons (studio free image, welcome credit) are seeded by code
  // under a fixed id; a second admin-made row would never grant.
  if (!isAdminCampaignKind(input.kind)) return { ok: false, error: "wrong_kind" };
  try {
    parseCampaignConfig(input.kind, input.config);
  } catch {
    return { ok: false, error: "invalid_config" };
  }
  const id = newPublicId();
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`INSERT INTO promo_campaign (id, name, kind, status, starts_at, ends_at, config, budget_micro, created_by)
          VALUES (${id}, ${input.name}, ${input.kind}, 'draft', ${input.startsAt ?? null}, ${input.endsAt ?? null},
                  ${JSON.stringify(input.config)}::jsonb, ${input.budgetMicro ?? null}, ${adminUserId})`
    );
    await writeAudit(tx, id, adminUserId, "create", {
      name: input.name,
      kind: input.kind,
      budgetMicro: input.budgetMicro ?? null,
    });
  });
  return { ok: true, id };
}

export async function updateCampaign(
  adminUserId: string,
  id: string,
  patch: {
    name?: string;
    status?: PromoCampaignStatus;
    config?: unknown;
    budgetMicro?: number | null;
    startsAt?: string | null;
    endsAt?: string | null;
  }
): Promise<Result<Record<never, never>>> {
  const { rows } = await db.execute<{
    kind: PromoCampaignKind;
    status: PromoCampaignStatus;
    granted_micro: string;
  }>(sql`SELECT kind, status, granted_micro FROM promo_campaign WHERE id = ${id}`);
  const current = rows[0];
  if (!current) return { ok: false, error: "not_found" };

  if (patch.status !== undefined && !canTransition(current.status, patch.status)) {
    return { ok: false, error: "invalid_transition" };
  }
  if (patch.config !== undefined) {
    try {
      parseCampaignConfig(current.kind, patch.config);
    } catch {
      return { ok: false, error: "invalid_config" };
    }
  }
  if (
    patch.budgetMicro !== undefined &&
    patch.budgetMicro !== null &&
    patch.budgetMicro < Number(current.granted_micro)
  ) {
    // Guarded here (not just by the DB CHECK) so the admin gets a real error.
    return { ok: false, error: "budget_below_granted" };
  }

  await db.transaction(async (tx) => {
    await tx.execute(
      sql`UPDATE promo_campaign SET
            name = COALESCE(${patch.name ?? null}, name),
            status = COALESCE(${patch.status ?? null}, status),
            config = COALESCE(${patch.config === undefined ? null : JSON.stringify(patch.config)}::jsonb, config),
            budget_micro = ${patch.budgetMicro === undefined ? sql`budget_micro` : (patch.budgetMicro ?? null)},
            starts_at = ${patch.startsAt === undefined ? sql`starts_at` : (patch.startsAt ?? null)},
            ends_at = ${patch.endsAt === undefined ? sql`ends_at` : (patch.endsAt ?? null)},
            updated_at = now()
          WHERE id = ${id}`
    );
    await writeAudit(tx, id, adminUserId, "update", {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.config !== undefined ? { config: patch.config } : {}),
      ...(patch.budgetMicro !== undefined ? { budgetMicro: patch.budgetMicro } : {}),
      ...(patch.startsAt !== undefined ? { startsAt: patch.startsAt } : {}),
      ...(patch.endsAt !== undefined ? { endsAt: patch.endsAt } : {}),
    });
  });
  return { ok: true };
}

/**
 * Generate codes for a redemption_code campaign: either `count` auto-generated
 * unguessable codes, or one `code` chosen by a human. Custom codes are
 * public-by-design (guessable), so they are refused when the campaign's
 * per-redemption grant exceeds MAX_CUSTOM_CODE_GRANT_MICRO — high-value codes
 * must be auto-generated.
 */
export async function generateCodes(
  adminUserId: string,
  campaignId: string,
  opts: ({ count: number } | { code: string }) & {
    maxRedemptions?: number | null;
    expiresAt?: string | null;
  }
): Promise<Result<{ codes: string[] }>> {
  const { rows } = await db.execute<{ kind: PromoCampaignKind; config: Record<string, unknown> }>(
    sql`SELECT kind, config FROM promo_campaign WHERE id = ${campaignId}`
  );
  const campaign = rows[0];
  if (!campaign) return { ok: false, error: "not_found" };
  if (campaign.kind !== "redemption_code") return { ok: false, error: "wrong_kind" };

  let codes: string[];
  if ("code" in opts) {
    const normalized = normalizeCode(opts.code);
    if (!normalized || normalized.length < MIN_CUSTOM_CODE_LENGTH) {
      return { ok: false, error: "code_invalid" };
    }
    const config = RedemptionCodeConfigSchema.safeParse(campaign.config);
    if (!config.success) return { ok: false, error: "invalid_config" };
    if (config.data.amountMicro > MAX_CUSTOM_CODE_GRANT_MICRO) {
      return { ok: false, error: "custom_code_too_valuable" };
    }
    codes = [normalized];
  } else {
    const count = Math.min(1000, Math.max(1, Math.floor(opts.count)));
    codes = Array.from({ length: count }, () => newPromoCode());
  }

  const inserted: string[] = [];
  await db.transaction(async (tx) => {
    for (const code of codes) {
      const attempt = async (candidate: string) =>
        tx.execute(
          sql`INSERT INTO promo_code (id, campaign_id, code, max_redemptions, expires_at)
              VALUES (${newPublicId()}, ${campaignId}, ${candidate}, ${opts.maxRedemptions ?? null}, ${opts.expiresAt ?? null})
              ON CONFLICT (code) DO NOTHING`
        );
      let res = await attempt(code);
      if ((res.rowCount ?? 0) === 0 && !("code" in opts)) {
        // Generated collision (~2^-59 per pair, or a stale row): short-id
        // convention is one retry with a fresh id, then give up loudly.
        const retry = newPromoCode();
        res = await attempt(retry);
        if ((res.rowCount ?? 0) > 0) inserted.push(retry);
        continue;
      }
      if ((res.rowCount ?? 0) > 0) inserted.push(code);
    }
    if (inserted.length > 0) {
      await writeAudit(tx, campaignId, adminUserId, "codes_generate", {
        count: inserted.length,
        custom: "code" in opts,
        maxRedemptions: opts.maxRedemptions ?? null,
        expiresAt: opts.expiresAt ?? null,
      });
    }
  });
  if ("code" in opts && inserted.length === 0) return { ok: false, error: "code_taken" };
  return { ok: true, codes: inserted };
}

export async function setCodeDisabled(
  adminUserId: string,
  campaignId: string,
  codeId: string,
  disabled: boolean
): Promise<Result<Record<never, never>>> {
  let found = false;
  await db.transaction(async (tx) => {
    const res = await tx.execute(
      sql`UPDATE promo_code SET disabled = ${disabled}
           WHERE id = ${codeId} AND campaign_id = ${campaignId}`
    );
    found = (res.rowCount ?? 0) > 0;
    if (found) {
      await writeAudit(tx, campaignId, adminUserId, disabled ? "code_disable" : "code_enable", {
        codeId,
      });
    }
  });
  return found ? { ok: true } : { ok: false, error: "not_found" };
}

export interface CampaignStats {
  redemptions: number;
  grantedMicro: number;
  reversedMicro: number;
  uniqueUsers: number;
  outstandingMicro: number;
}

export async function campaignStats(campaignId: string): Promise<CampaignStats> {
  const { rows } = await db.execute<{
    redemptions: string;
    granted: string;
    unique_users: string;
    outstanding: string;
  }>(
    sql`SELECT COUNT(*) AS redemptions,
               COALESCE(SUM(amount_micro), 0) AS granted,
               COUNT(DISTINCT user_id) AS unique_users,
               COALESCE(SUM(remaining_micro) FILTER (WHERE expires_at IS NULL OR expires_at > now()), 0) AS outstanding
          FROM promo_redemption WHERE campaign_id = ${campaignId}`
  );
  const r = rows[0];
  // Reversal rows (expiry/clawback) stamp meta.redemptionId but NOT campaignId,
  // so recover the campaign through promo_redemption — a meta->>'campaignId'
  // filter silently counted 0 forever (and a meta fix wouldn't heal old rows).
  // `ref_id IS NOT NULL` is a no-op for promo rows (always expire:/clawback:<id>)
  // but makes the PARTIAL (source, ref_id) index eligible — without it this is a
  // full ledger scan (db:explain verified both shapes at 200k rows).
  const reversed = await db.execute<{ reversed: string }>(
    sql`SELECT COALESCE(-SUM(l.amount_micro), 0) AS reversed
          FROM wallet_ledger l
          JOIN promo_redemption r ON r.id::text = l.meta->>'redemptionId'
         WHERE l.source = 'promo' AND l.amount_micro < 0 AND l.ref_id IS NOT NULL
           AND r.campaign_id = ${campaignId}`
  );
  return {
    redemptions: Number(r?.redemptions ?? 0),
    grantedMicro: Number(r?.granted ?? 0),
    reversedMicro: Number(reversed.rows[0]?.reversed ?? 0),
    uniqueUsers: Number(r?.unique_users ?? 0),
    outstandingMicro: Number(r?.outstanding ?? 0),
  };
}

export async function listCampaigns(): Promise<CampaignRow[]> {
  const { rows } = await db.execute<{
    id: string;
    name: string;
    kind: PromoCampaignKind;
    status: PromoCampaignStatus;
    starts_at: string | null;
    ends_at: string | null;
    config: Record<string, unknown>;
    budget_micro: string | null;
    granted_micro: string;
    created_by: string;
    created_at: string;
    updated_at: string;
    redemptions: string;
    unique_users: string;
    outstanding: string;
    codes: string;
  }>(
    sql`SELECT camp.*, COALESCE(r.redemptions, 0) AS redemptions,
               COALESCE(r.unique_users, 0) AS unique_users,
               COALESCE(r.outstanding, 0) AS outstanding,
               COALESCE(c.codes, 0) AS codes
          FROM promo_campaign camp
          LEFT JOIN LATERAL (
            SELECT COUNT(*) AS redemptions, COUNT(DISTINCT user_id) AS unique_users,
                   COALESCE(SUM(remaining_micro) FILTER (WHERE expires_at IS NULL OR expires_at > now()), 0) AS outstanding
              FROM promo_redemption WHERE campaign_id = camp.id
          ) r ON true
          LEFT JOIN LATERAL (
            SELECT COUNT(*) AS codes FROM promo_code WHERE campaign_id = camp.id
          ) c ON true
         ORDER BY camp.created_at DESC`
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    status: r.status,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    config: r.config,
    budgetMicro: r.budget_micro === null ? null : Number(r.budget_micro),
    grantedMicro: Number(r.granted_micro),
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    redemptions: Number(r.redemptions),
    uniqueUsers: Number(r.unique_users),
    outstandingMicro: Number(r.outstanding),
    codes: Number(r.codes),
  }));
}

export interface CodeRow {
  id: string;
  code: string;
  maxRedemptions: number | null;
  redeemedCount: number;
  disabled: boolean;
  expiresAt: string | null;
  createdAt: string;
}

export async function listCodes(campaignId: string): Promise<CodeRow[]> {
  const { rows } = await db.execute<{
    id: string;
    code: string;
    max_redemptions: string | null;
    redeemed_count: string;
    disabled: boolean;
    expires_at: string | null;
    created_at: string;
  }>(
    sql`SELECT id, code, max_redemptions, redeemed_count, disabled, expires_at, created_at
          FROM promo_code WHERE campaign_id = ${campaignId} ORDER BY created_at DESC`
  );
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    maxRedemptions: r.max_redemptions === null ? null : Number(r.max_redemptions),
    redeemedCount: Number(r.redeemed_count),
    disabled: r.disabled,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }));
}

export interface AuditRow {
  id: string;
  actor: string;
  action: string;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export async function listAudit(campaignId: string, limit = 50): Promise<AuditRow[]> {
  const lim = Math.min(200, Math.max(1, limit));
  const { rows } = await db.execute<{
    id: string;
    actor: string;
    action: string;
    detail: Record<string, unknown> | null;
    created_at: string;
  }>(
    sql`SELECT id, actor, action, detail, created_at FROM promo_audit
         WHERE campaign_id = ${campaignId} ORDER BY created_at DESC LIMIT ${lim}`
  );
  return rows.map((r) => ({
    id: r.id,
    actor: r.actor,
    action: r.action,
    detail: r.detail,
    createdAt: r.created_at,
  }));
}

export interface RedemptionRow {
  id: string;
  userId: string;
  /** Resolved at read time; null when the account no longer exists. */
  email: string | null;
  /** The redeemed code; null = a code-less grant (top-up bonus or the studio
   *  free image — the campaign kind says which; code_id IS NULL discriminant). */
  code: string | null;
  amountMicro: number;
  remainingMicro: number;
  expiresAt: string | null;
  createdAt: string;
}

/** One campaign's redemptions, newest first, for the admin detail page.
 * Emails come from a LEFT JOIN (redeemers are unbounded — the admin pages'
 * 500-user client-side map doesn't cover them; a deleted user yields null). */
export async function listRedemptions(
  campaignId: string,
  opts: { limit: number; offset: number }
): Promise<{ redemptions: RedemptionRow[]; total: number }> {
  // Non-finite input (NaN slipping past a caller) must clamp, not reach SQL.
  const limit = Math.min(200, Math.max(1, Math.floor(Number.isFinite(opts.limit) ? opts.limit : 50)));
  const offset = Math.max(0, Math.floor(Number.isFinite(opts.offset) ? opts.offset : 0));
  const totalRes = await db.execute<{ n: string }>(
    sql`SELECT COUNT(*) AS n FROM promo_redemption WHERE campaign_id = ${campaignId}`
  );
  const { rows } = await db.execute<{
    id: string;
    user_id: string;
    email: string | null;
    code: string | null;
    amount_micro: string;
    remaining_micro: string;
    expires_at: string | null;
    created_at: string;
  }>(
    sql`SELECT r.id, r.user_id, u.email, c.code,
               r.amount_micro, r.remaining_micro, r.expires_at, r.created_at
          FROM promo_redemption r
          LEFT JOIN "user" u ON u.id = r.user_id
          LEFT JOIN promo_code c ON c.id = r.code_id
         WHERE r.campaign_id = ${campaignId}
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT ${limit} OFFSET ${offset}`
  );
  return {
    redemptions: rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      email: r.email,
      code: r.code,
      amountMicro: Number(r.amount_micro),
      remainingMicro: Number(r.remaining_micro),
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    })),
    total: Number(totalRes.rows[0]?.n ?? 0),
  };
}
