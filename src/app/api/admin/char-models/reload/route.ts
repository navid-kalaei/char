import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth/current-user";
import { reloadCharConfig, getAdminCatalogView } from "@/lib/billing/char-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only: clear the memoized catalog loader and re-read data/char-models.yaml
 * so an edited file takes effect without a process restart. Returns the fresh
 * admin view (keys stripped) including any validation error from the new file.
 */
export async function POST() {
  const denied = await requireAdminApi();
  if (denied) return denied;
  try {
    await reloadCharConfig();
  } catch {
    // getAdminCatalogView re-runs the load and reports the error in its payload.
  }
  return NextResponse.json(await getAdminCatalogView());
}
