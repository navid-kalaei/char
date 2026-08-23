import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { readHealthReport, runAndStoreHealth } from "@/lib/billing/char-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only. GET returns the LAST persisted health report (written by the
 * dashboard button or the 5-minute poller) without re-probing — cheap, so the
 * page can show status on load. POST runs a fresh LIVE check (one 1-token
 * generate per backend, billed as ~nothing) and persists it.
 */
export const GET = withAdmin(async (_req, _ctx, _userId) => {
  return NextResponse.json({ report: await readHealthReport() });
});

export const POST = withAdmin(async (_req, _ctx, userId) => {
  return NextResponse.json({ report: await runAndStoreHealth(userId) });
});
