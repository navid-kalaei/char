// Admin provider health — per rail: configured, last webhook received, last
// snapshot export, snapshot count, and the LIVE drift count (diff of stored
// snapshots vs the topup mirror; no provider API calls, so this is cheap and
// works even after a provider account is lost).

import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import {
  computeProviderDrifts,
  providerStatuses,
} from "@/lib/billing/provider-snapshots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withAdmin(async () => {
  const statuses = await providerStatuses();
  const providers = await Promise.all(
    statuses.map(async (status) => {
      const drifts = await computeProviderDrifts(status.provider);
      return { ...status, driftCount: drifts.length, drifts: drifts.slice(0, 20) };
    })
  );
  return NextResponse.json({ providers });
});
