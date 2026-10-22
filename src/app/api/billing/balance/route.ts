import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { getBalance } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { isCharCatalogEnabled } from "@/lib/billing/char-catalog";
import { activeProviderIds } from "@/lib/billing/payment-providers-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The session user's wallet balance. ALWAYS scoped to the verified session id —
 * never a value from the request. Returns both µUSD (authoritative) and USD
 * (for display). `available` already subtracts in-flight reserves.
 */
export const GET = withUser(async (_req, _ctx, userId) => {
  const b = await getBalance(userId);
  const active = activeProviderIds();
  return NextResponse.json({
    currency: b.currency,
    balanceMicro: b.balanceMicro,
    availableMicro: b.availableMicro,
    heldMicro: b.heldMicro,
    balanceUsd: b.balanceMicro / MICRO_PER_USD,
    availableUsd: b.availableMicro / MICRO_PER_USD,
    managedEnabled: await isCharCatalogEnabled(),
    topupEnabled: active.length > 0,
    // Rails switched on (CHAR_PAYMENT_RAILS) AND keyed — the billing form and
    // studio sheet render buttons only for these (checkout creation re-gates).
    activeProviders: active,
  });
});
