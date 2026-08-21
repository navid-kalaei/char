"use client";

// Live top-up bonus offers, shown beside the Add-funds controls. Advisory
// content: an outage or empty set renders NOTHING — it must never break or
// clutter the funding page (the server grants bonuses regardless of display).

import { Gift } from "lucide-react";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import type { PromoOffer, PromoOffersResponse } from "@/app/api/promo/offers/route";
import { PROMO_OFFERS_API } from "@/lib/api-urls";

function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

function offerLine(o: PromoOffer): string {
  const qualifier = o.minTopupUsd > 0 ? `Top up ${usd(o.minTopupUsd)}+` : "Any top-up";
  const bonus =
    o.bonusPercent !== undefined
      ? `+${o.bonusPercent}% bonus credit${o.maxBonusUsd !== undefined ? ` (up to ${usd(o.maxBonusUsd)})` : ""}`
      : `+${usd(o.bonusUsd ?? 0)} bonus credit`;
  const notes = [
    ...(o.everyTopup ? [] : ["first top-up only"]),
    ...(o.expiresDays !== undefined ? [`credit lasts ${o.expiresDays} days`] : []),
    ...(o.endsAt
      ? [
          `ends ${new Date(o.endsAt).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
          })}`,
        ]
      : []),
  ];
  return `${qualifier} → ${bonus}${notes.length > 0 ? ` · ${notes.join(" · ")}` : ""}`;
}

export function TopupOffers() {
  const { data, error } = useApiQuery<PromoOffersResponse>(PROMO_OFFERS_API, undefined, {
    revalidateOnFocus: false,
  });
  if (error || !data || data.offers.length === 0) return null;
  return (
    <div className="space-y-1 rounded-lg border border-primary/40 bg-primary/5 px-4 py-3 text-sm">
      {data.offers.map((o, i) => (
        <p key={`${o.name}-${i}`} className="flex items-center gap-2">
          <Gift className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span>{offerLine(o)}</span>
        </p>
      ))}
    </div>
  );
}
