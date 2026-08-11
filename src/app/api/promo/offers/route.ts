// GET /api/promo/offers — the LIVE top-up bonus offers, display-safe fields
// only, for the funding page ("Top up $10+ → +20% bonus credit"). Multiple
// offers can be live at once (they stack); the client renders all of them.
//
// withUser, not public, on purpose: logged-out visitors can't enumerate live
// promotions. Making this public later is a deliberate proxy.ts edit.
// The display-safe projection happens in activeBonusOffers() — campaign id,
// budget, granted, and per-user caps never reach this route.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { activeBonusOffers } from "@/lib/billing/promo/promo";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface PromoOffer {
  name: string;
  minTopupUsd: number;
  /** Exactly one of bonusPercent / bonusUsd is present (mirrors the config). */
  bonusPercent?: number;
  bonusUsd?: number;
  maxBonusUsd?: number;
  everyTopup: boolean;
  expiresDays?: number;
  endsAt: string | null;
}

export interface PromoOffersResponse {
  offers: PromoOffer[];
}

export const GET = withUser(async () => {
  const offers = await activeBonusOffers();
  const payload: PromoOffersResponse = {
    offers: offers.map((o) => ({
      name: o.name,
      minTopupUsd: o.minTopupMicro / MICRO_PER_USD,
      ...(o.bonusPercent !== undefined ? { bonusPercent: o.bonusPercent } : {}),
      ...(o.bonusMicro !== undefined ? { bonusUsd: o.bonusMicro / MICRO_PER_USD } : {}),
      ...(o.maxBonusMicro !== undefined
        ? { maxBonusUsd: o.maxBonusMicro / MICRO_PER_USD }
        : {}),
      everyTopup: o.everyTopup,
      ...(o.expiresDays !== undefined ? { expiresDays: o.expiresDays } : {}),
      endsAt: o.endsAt,
    })),
  };
  return NextResponse.json(payload);
});
