import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { getPlatformStats, getUserBreakdown, type Breakdown } from "@/lib/billing/wallet-analytics";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_DAYS = new Set([7, 30, 90, 0]);

/** Platform-wide billing observability for admins: money in, spend, COGS,
 * margin, outstanding liability, a daily series, and top models/characters by
 * revenue. `?days=7|30|90|0` windows the flow stats (0 = all time). Admin-gated. */
export const GET = withAdmin(async (req, _ctx, _userId) => {
  const raw = Number(new URL(req.url).searchParams.get("days") ?? 30);
  const days = ALLOWED_DAYS.has(raw) ? raw : 30;

  const [s, userRows] = await Promise.all([getPlatformStats(days), getUserBreakdown(days)]);
  const usd = (m: number) => m / MICRO_PER_USD;
  const mapBreakdown = (b: Breakdown[]) =>
    b.map((x) => ({
      key: x.key,
      revenueUsd: usd(x.revenueMicro),
      costUsd: usd(x.costMicro),
      marginUsd: usd(x.marginMicro),
      turns: x.turns,
    }));

  return NextResponse.json({
    sinceDays: s.sinceDays,
    topupsUsd: usd(s.topupsMicro),
    compedUsd: usd(s.compedMicro),
    spentUsd: usd(s.spentMicro),
    providerCostUsd: usd(s.providerCostMicro),
    marginUsd: usd(s.marginMicro),
    refundedUsd: usd(s.refundedMicro),
    liabilityUsd: usd(s.liabilityMicro),
    fundedWallets: s.fundedWallets,
    daily: s.daily.map((d) => ({
      day: d.day,
      addedUsd: usd(d.addedMicro),
      spentUsd: usd(d.spentMicro),
      marginUsd: usd(d.marginMicro),
    })),
    topModels: mapBreakdown(s.topModels),
    topCharacters: mapBreakdown(s.topCharacters),
    users: userRows.map((u) => ({
      userId: u.userId,
      topupsUsd: usd(u.topupsMicro),
      compedUsd: usd(u.compedMicro),
      spentUsd: usd(u.spentMicro),
      marginUsd: usd(u.marginMicro),
      turns: u.turns,
      balanceUsd: usd(u.balanceMicro),
    })),
  });
});
