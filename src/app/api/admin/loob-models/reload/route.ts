import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth/current-user";
import { reloadLoobConfig, getAdminCatalogView } from "@/lib/billing/loob-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only: clear the memoized catalog loader and re-read data/loob-models.yaml
 * so an edited file takes effect without a process restart. Returns the fresh
 * admin view (keys stripped) including any validation error from the new file.
 */
export async function POST() {
  const denied = await requireAdminApi();
  if (denied) return denied;
  try {
    await reloadLoobConfig();
  } catch {
    // getAdminCatalogView re-runs the load and reports the error in its payload.
  }
  return NextResponse.json(await getAdminCatalogView());
}
