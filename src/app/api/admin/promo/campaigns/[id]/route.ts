// Admin promo campaign detail — stats + codes + audit tail, and PATCH for
// edits/status transitions (validated by promo-admin's status machine; every
// mutation writes promo_audit).

import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  adminPromoErrorStatus,
  campaignStats,
  listAudit,
  listCampaigns,
  listCodes,
  updateCampaign,
  type AuditRow,
  type CampaignRow,
  type CampaignStats,
  type CodeRow,
} from "@/lib/billing/promo/promo-admin";
import { PROMO_CAMPAIGN_STATUSES } from "@/lib/billing/promo/promo-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const IsoDate = z.iso.datetime({ offset: true });

const PatchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    status: z.enum(PROMO_CAMPAIGN_STATUSES).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    budgetMicro: z.number().int().positive().nullable().optional(),
    startsAt: IsoDate.nullable().optional(),
    endsAt: IsoDate.nullable().optional(),
  })
  .refine((p) => Object.keys(p).length > 0, { message: "empty patch" });

function campaignId(params: Record<string, string | string[]>): string | null {
  const id = params.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** The GET response — named so the admin UI imports it (`import type`)
 * instead of hand-mirroring the payload. */
export interface CampaignDetailResponse {
  campaign: CampaignRow;
  stats: CampaignStats;
  codes: CodeRow[];
  audit: AuditRow[];
}

export const GET = withAdmin(async (_req, ctx) => {
  const id = campaignId(await ctx.params);
  if (!id) return NextResponse.json({ error: "not_found" }, { status: 404 });
  // ponytail: list-then-find — campaigns number in the dozens; a dedicated
  // single-row query can come with real volume.
  const campaign = (await listCampaigns()).find((c) => c.id === id);
  if (!campaign) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const [stats, codes, audit] = await Promise.all([
    campaignStats(id),
    listCodes(id),
    listAudit(id),
  ]);
  const payload: CampaignDetailResponse = { campaign, stats, codes, audit };
  return NextResponse.json(payload);
});

export const PATCH = withAdmin(async (req, ctx, adminUserId) => {
  const id = campaignId(await ctx.params);
  if (!id) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const parsed = await readJsonBody(req, PatchSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const result = await updateCampaign(adminUserId, id, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: adminPromoErrorStatus(result.error) }
    );
  }
  return NextResponse.json({ ok: true });
});
