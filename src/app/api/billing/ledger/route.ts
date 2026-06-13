import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { getLedger } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The session user's wallet ledger (credits + debits). Always session-scoped. */
export async function GET(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const rows = await getLedger(userId, { limit, offset });
  return NextResponse.json({
    entries: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      amountUsd: r.amountMicro / MICRO_PER_USD,
      balanceAfterUsd: r.balanceAfterMicro / MICRO_PER_USD,
      source: r.source,
      createdAt: r.createdAt,
      meta: r.meta,
    })),
  });
}
