import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth/current-user";
import { readHealthReport, runAndStoreHealth } from "@/lib/billing/char-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only. GET returns the LAST persisted health report (written by the
 * dashboard button or the 5-minute poller) without re-probing — cheap, so the
 * page can show status on load. POST runs a fresh LIVE check (one 1-token
 * generate per backend, billed as ~nothing) and persists it.
 */
export async function GET() {
  const denied = await requireAdminApi();
  if (denied) return denied;
  return NextResponse.json({ report: await readHealthReport() });
}

export async function POST() {
  const denied = await requireAdminApi();
  if (denied) return denied;
  return NextResponse.json({ report: await runAndStoreHealth() });
}
