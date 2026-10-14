import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { userLabelsById } from "@/lib/auth/user-refs";
import { getPlatformStats, getUserBreakdown, type Breakdown } from "@/lib/billing/wallet-analytics";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_DAYS = new Set([7, 30, 90, 0]);

/** One (model|character) revenue/cost group, in USD. */
export interface StatsBreakdownRow {
  key: string;
  revenueUsd: number;
  costUsd: number;
  marginUsd: number;
  turns: number;
}

/**
 * The GET response — the µUSD→USD projection of the analytics types, named so
 * PlatformOverview imports it (`import type`) instead of hand-mirroring it.
 */
export interface StatsResponse {
  sinceDays: number;
  topupsUsd: number;
  compedUsd: number;
  /** Promo credit granted in the window (codes, top-up bonuses, free grants). */
  promoGrantedUsd: number;
  /** Promo credit reversed in the window (expiry sweeps + clawbacks). */
  promoReversedUsd: number;
  /** Unspent, unexpired promo credit outstanding (point-in-time liability). */
  promoOutstandingUsd: number;
  spentUsd: number;
  /** The promo-funded share of priced spend (giveaway, not cash). */
  promoFundedUsd: number;
  providerCostUsd: number;
  /** CASH margin: revenue − promo-funded − provider cost. */
  marginUsd: number;
  refundedUsd: number;
  liabilityUsd: number;
  fundedWallets: number;
  daily: { day: string; addedUsd: number; spentUsd: number; marginUsd: number }[];
  topModels: StatsBreakdownRow[];
  topCharacters: StatsBreakdownRow[];
  users: {
    userId: string;
    /** null when the user row is gone — the panel falls back to the id. */
    email: string | null;
    topupsUsd: number;
    compedUsd: number;
    promoUsd: number;
    spentUsd: number;
    marginUsd: number;
    turns: number;
    balanceUsd: number;
  }[];
}

/** Platform-wide billing observability for admins: money in, spend, COGS,
 * margin, outstanding liability, a daily series, and top models/characters by
 * revenue. `?days=7|30|90|0` windows the flow stats (0 = all time). Admin-gated. */
export const GET = withAdmin(async (req, _ctx, _userId) => {
  const raw = Number(new URL(req.url).searchParams.get("days") ?? 30);
  const days = ALLOWED_DAYS.has(raw) ? raw : 30;

  const [s, userRows] = await Promise.all([getPlatformStats(days), getUserBreakdown(days)]);
  // §10 A2 at the wire: the breakdown rows key on the ledger's uuid; the admin
  // client (adminUserUrl) speaks user.short_id only. Same mapping as the risk
  // route — uuid falls back to itself when no ref row exists; the email rides
  // on the row so the panel needs no user table.
  const labels = await userLabelsById(userRows.map((u) => u.userId));
  const usd = (m: number) => m / MICRO_PER_USD;
  const mapBreakdown = (b: Breakdown[]): StatsBreakdownRow[] =>
    b.map((x) => ({
      key: x.key,
      revenueUsd: usd(x.revenueMicro),
      costUsd: usd(x.costMicro),
      marginUsd: usd(x.marginMicro),
      turns: x.turns,
    }));

  const payload: StatsResponse = {
    sinceDays: s.sinceDays,
    topupsUsd: usd(s.topupsMicro),
    compedUsd: usd(s.compedMicro),
    promoGrantedUsd: usd(s.promoGrantedMicro),
    promoReversedUsd: usd(s.promoReversedMicro),
    promoOutstandingUsd: usd(s.promoOutstandingMicro),
    spentUsd: usd(s.spentMicro),
    promoFundedUsd: usd(s.promoFundedMicro),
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
      userId: labels.get(u.userId)?.ref ?? u.userId,
      email: labels.get(u.userId)?.email ?? null,
      topupsUsd: usd(u.topupsMicro),
      compedUsd: usd(u.compedMicro),
      promoUsd: usd(u.promoMicro),
      spentUsd: usd(u.spentMicro),
      marginUsd: usd(u.marginMicro),
      turns: u.turns,
      balanceUsd: usd(u.balanceMicro),
    })),
  };
  return NextResponse.json(payload);
});
