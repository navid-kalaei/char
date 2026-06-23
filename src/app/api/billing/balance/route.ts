import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { getBalance } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/usage-pricing";
import { isCharCatalogEnabled } from "@/lib/billing/char-catalog";
import { isStripeConfigured } from "@/lib/billing/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The session user's wallet balance. ALWAYS scoped to the verified session id —
 * never a value from the request. Returns both µUSD (authoritative) and USD
 * (for display). `available` already subtracts in-flight reserves.
 */
export async function GET() {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const b = await getBalance(userId);
  return NextResponse.json({
    currency: b.currency,
    balanceMicro: b.balanceMicro,
    availableMicro: b.availableMicro,
    heldMicro: b.heldMicro,
    balanceUsd: b.balanceMicro / MICRO_PER_USD,
    availableUsd: b.availableMicro / MICRO_PER_USD,
    managedEnabled: await isCharCatalogEnabled(),
    topupEnabled: isStripeConfigured(),
  });
}
