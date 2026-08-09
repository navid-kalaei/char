import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { getBalance } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { isCharCatalogEnabled } from "@/lib/billing/char-catalog";
import {
  anyProviderConfigured,
  configuredProviderIds,
} from "@/lib/billing/payment-providers-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The session user's wallet balance. ALWAYS scoped to the verified session id —
 * never a value from the request. Returns both µUSD (authoritative) and USD
 * (for display). `available` already subtracts in-flight reserves.
 */
export const GET = withUser(async (_req, _ctx, userId) => {
  const b = await getBalance(userId);
  return NextResponse.json({
    currency: b.currency,
    balanceMicro: b.balanceMicro,
    availableMicro: b.availableMicro,
    heldMicro: b.heldMicro,
    balanceUsd: b.balanceMicro / MICRO_PER_USD,
    availableUsd: b.availableMicro / MICRO_PER_USD,
    managedEnabled: await isCharCatalogEnabled(),
    topupEnabled: anyProviderConfigured(),
    // Which rails have keys on this instance — the billing form only renders
    // buttons for these (server still re-gates checkout creation with a 503).
    configuredProviders: configuredProviderIds(),
  });
});
