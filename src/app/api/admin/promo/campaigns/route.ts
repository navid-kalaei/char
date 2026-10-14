// Admin promo campaigns — list + create. Thin wrappers over
// lib/billing/promo/promo-admin.ts (which owns validation, the status machine,
// and the promo_audit trail). withAdmin = admin AND 2FA-enrolled.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  adminPromoErrorStatus,
  createCampaign,
  listCampaigns,
  type CampaignRow,
} from "@/lib/billing/promo/promo-admin";
import { ADMIN_CAMPAIGN_KINDS } from "@/lib/billing/promo/promo-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const IsoDate = z.iso.datetime({ offset: true });

const CreateSchema = z.object({
  name: z.string().min(1).max(200),
  // System singleton kinds are refused here AND in createCampaign.
  kind: z.enum(ADMIN_CAMPAIGN_KINDS),
  // Per-kind shape is validated by promo-config inside createCampaign; this
  // only pins "a JSON object".
  config: z.record(z.string(), z.unknown()),
  budgetMicro: z.number().int().positive().nullable().optional(),
  startsAt: IsoDate.nullable().optional(),
  endsAt: IsoDate.nullable().optional(),
});

/** The GET response — named so the admin UI imports it (`import type`). */
export interface CampaignsResponse {
  campaigns: CampaignRow[];
}

export const GET = withAdmin(async () => {
  const payload: CampaignsResponse = { campaigns: await listCampaigns() };
  return NextResponse.json(payload);
});

export const POST = withAdmin(async (req, _ctx, adminUserId) => {
  const parsed = await readJsonBody(req, CreateSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const result = await createCampaign(adminUserId, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: adminPromoErrorStatus(result.error) }
    );
  }
  return NextResponse.json({ id: result.id }, { status: 201 });
});
