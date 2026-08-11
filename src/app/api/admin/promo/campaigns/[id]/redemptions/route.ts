// Admin promo campaign redemptions — who redeemed, when, how much, remaining,
// expiry. Paginated (newest first); emails are resolved by the lib's LEFT JOIN
// (redeemers are unbounded, unlike the 500-user map the billing page ships).

import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import {
  listCampaigns,
  listRedemptions,
  type RedemptionRow,
} from "@/lib/billing/promo/promo-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Invalid/absent params silently fall back to defaults (stats-route precedent). */
const QuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export interface RedemptionsResponse {
  redemptions: RedemptionRow[];
  total: number;
}

function campaignId(params: Record<string, string | string[]>): string | null {
  const id = params.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export const GET = withAdmin(async (req, ctx) => {
  const id = campaignId(await ctx.params);
  if (!id) return NextResponse.json({ error: "not_found" }, { status: 404 });
  // ponytail: list-then-find existence check, same as the sibling detail route.
  if (!(await listCampaigns()).some((c) => c.id === id)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const parsed = QuerySchema.safeParse(
    Object.fromEntries(new URL(req.url).searchParams)
  );
  const { limit, offset } = parsed.success ? parsed.data : { limit: 50, offset: 0 };
  const payload: RedemptionsResponse = await listRedemptions(id, { limit, offset });
  return NextResponse.json(payload);
});
