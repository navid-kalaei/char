// GET /api/promo/grants — the signed-in user's LIVE promo grants for the billing
// page's promo-credit display ("$1.20 of promo credit, expires Sep 9").
// Session-scoped only: the read is keyed by the verified userId, nothing else.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { activePromoGrants } from "@/lib/billing/promo/promo";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The GET response — USD floats at the display edge, like /api/billing/*.
 * Named so the client imports it (`import type`) instead of hand-mirroring. */
export interface PromoMineResponse {
  grants: {
    id: string;
    kind: "promo_code" | "topup_bonus" | "studio_first_free";
    amountUsd: number;
    remainingUsd: number;
    expiresAt: string | null;
    createdAt: string;
  }[];
  totalRemainingUsd: number;
}

export const GET = withUser(async (_req, _ctx, userId) => {
  const grants = await activePromoGrants(userId);
  const payload: PromoMineResponse = {
    grants: grants.map((g) => ({
      id: g.id,
      kind: g.kind,
      amountUsd: g.amountMicro / MICRO_PER_USD,
      remainingUsd: g.remainingMicro / MICRO_PER_USD,
      expiresAt: g.expiresAt,
      createdAt: g.createdAt,
    })),
    totalRemainingUsd:
      grants.reduce((sum, g) => sum + g.remainingMicro, 0) / MICRO_PER_USD,
  };
  return NextResponse.json(payload);
});
