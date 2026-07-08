import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { reloadCharConfig, getAdminCatalogView } from "@/lib/billing/char-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only: clear the memoized catalog loader so the next load re-probes
 * Postgres (the source of truth) — picking up another replica's edit immediately
 * instead of waiting for the TTL. Falls back to the YAML seed file when no DB doc
 * exists. Returns the fresh admin view (keys stripped) including any validation
 * error from the reloaded config.
 */
export const POST = withAdmin(async (_req, _ctx, _userId) => {
  try {
    await reloadCharConfig();
  } catch {
    // getAdminCatalogView re-runs the load and reports the error in its payload.
  }
  return NextResponse.json(await getAdminCatalogView());
});
