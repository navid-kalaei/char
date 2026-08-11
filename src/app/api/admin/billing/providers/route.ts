// Admin provider health — per rail: configured, last webhook received, last
// snapshot export, snapshot count, and the LIVE drift count (diff of stored
// snapshots vs the topup mirror; no provider API calls, so this is cheap and
// works even after a provider account is lost).

import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import {
  computeProviderDrifts,
  providerStatuses,
  type ProviderStatus,
} from "@/lib/billing/provider-snapshots";
import type { ProviderDrift } from "@/lib/billing/provider-reconcile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The GET response — named so the admin UI imports it (`import type`)
 * instead of hand-mirroring. `drifts` is capped at 20; `driftCount` is live. */
export interface ProvidersResponse {
  providers: (ProviderStatus & { driftCount: number; drifts: ProviderDrift[] })[];
}

export const GET = withAdmin(async () => {
  const statuses = await providerStatuses();
  const providers = await Promise.all(
    statuses.map(async (status) => {
      const drifts = await computeProviderDrifts(status.provider);
      return { ...status, driftCount: drifts.length, drifts: drifts.slice(0, 20) };
    })
  );
  const payload: ProvidersResponse = { providers };
  return NextResponse.json(payload);
});
