"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import type { StatsBreakdownRow, StatsResponse } from "@/app/api/admin/billing/stats/route";
import { adminBillingStatsApi } from "@/lib/api-urls";
import { PROMO_FUNDED_STAMP_SINCE } from "@/lib/billing/margin-sql";

// The route's own response type — imported, not re-typed (`import type` is
// erased, so no server code ships to the client).
type Stats = StatsResponse;
type DailyPoint = StatsResponse["daily"][number];
type BreakdownRow = StatsBreakdownRow;
type UserRow = StatsResponse["users"][number];

const RANGES: Array<{ label: string; days: number }> = [
  { label: "7d", days: 7 },
  { label: "30d", days: 30 },
  { label: "90d", days: 90 },
  { label: "All", days: 0 },
];

function usd(n: number): string {
  const sign = n < 0 ? "−" : "";
  return `${sign}$${Math.abs(n).toFixed(2)}`;
}

function StatCard({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: React.ReactNode;
  tone?: "pos" | "muted";
}) {
  return (
    <div className="rounded-lg border bg-background/40 p-4">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div
        className={`mt-1 text-2xl font-semibold tabular-nums ${
          tone === "pos" ? "text-success" : tone === "muted" ? "text-muted-foreground" : ""
        }`}
      >
        {value}
      </div>
      {hint ? <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

function Chart({ daily }: { daily: DailyPoint[] }) {
  const max = Math.max(0.0001, ...daily.map((d) => Math.max(d.addedUsd, d.spentUsd)));
  const hasActivity = daily.some((d) => d.addedUsd > 0 || d.spentUsd > 0);
  if (!hasActivity) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        No activity in this period.
      </p>
    );
  }
  return (
    <div>
      <div className="flex h-36 items-end gap-1">
        {daily.map((d) => (
          <div
            key={d.day}
            className="flex flex-1 items-end justify-center gap-px"
            style={{ height: "100%" }}
            title={`${d.day}\nAdded ${usd(d.addedUsd)}\nSpent ${usd(d.spentUsd)}\nMargin ${usd(d.marginUsd)}`}
          >
            <div
              className="w-1/2 rounded-t-sm bg-success/70"
              style={{ height: `${(d.addedUsd / max) * 100}%` }}
            />
            <div
              className="w-1/2 rounded-t-sm bg-sky-500/70"
              style={{ height: `${(d.spentUsd / max) * 100}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
        <span>{daily[0]?.day}</span>
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-sm bg-success/70" /> Added
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-sm bg-sky-500/70" /> Spent
          </span>
        </div>
        <span>{daily[daily.length - 1]?.day}</span>
      </div>
    </div>
  );
}

function BreakdownTable({
  title,
  rows,
  mono,
  empty,
}: {
  title: string;
  rows: BreakdownRow[];
  mono?: boolean;
  empty: string;
}) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="py-1.5 pr-3 font-medium">{title.includes("model") ? "Model" : "Character"}</th>
                <th className="py-1.5 pr-3 text-right font-medium">Turns</th>
                <th className="py-1.5 pr-3 text-right font-medium">Revenue</th>
                <th className="py-1.5 text-right font-medium">Margin</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className={`max-w-[18rem] truncate py-2 pr-3 ${mono ? "font-mono text-xs" : ""}`}>
                    {r.key || "—"}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums text-muted-foreground">{r.turns}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{usd(r.revenueUsd)}</td>
                  <td
                    className={`py-2 text-right tabular-nums ${
                      r.marginUsd > 0 ? "text-success" : ""
                    }`}
                  >
                    {usd(r.marginUsd)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

type SortKey = "topupsUsd" | "promoUsd" | "spentUsd" | "marginUsd" | "balanceUsd" | "turns";

function UsersTable({ rows }: { rows: UserRow[] }) {
  const [sort, setSort] = React.useState<SortKey>("spentUsd");
  const [dir, setDir] = React.useState<"desc" | "asc">("desc");

  const sorted = React.useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      const d = (a[sort]) - (b[sort]);
      return dir === "desc" ? -d : d;
    });
    return copy;
  }, [rows, sort, dir]);

  function toggle(key: SortKey) {
    if (sort === key) setDir((d) => (d === "desc" ? "asc" : "desc"));
    else {
      setSort(key);
      setDir("desc");
    }
  }

  const cols: Array<{ key: SortKey; label: string }> = [
    { key: "topupsUsd", label: "Topped up" },
    { key: "promoUsd", label: "Promo" },
    { key: "spentUsd", label: "Spent" },
    { key: "marginUsd", label: "Margin" },
    { key: "balanceUsd", label: "Balance" },
    { key: "turns", label: "Turns" },
  ];

  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">No user activity in this period.</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs uppercase tracking-wide text-muted-foreground">
            <th className="py-1.5 pr-3 text-left font-medium">User</th>
            {cols.map((c) => (
              <th key={c.key} className="py-1.5 pl-3 text-right font-medium">
                <button
                  type="button"
                  onClick={() => toggle(c.key)}
                  className="inline-flex items-center gap-1 hover:text-foreground"
                >
                  {c.label}
                  <span className="text-[10px]">
                    {sort === c.key ? (dir === "desc" ? "▼" : "▲") : "↕"}
                  </span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {sorted.map((u) => (
            <tr key={u.userId}>
              <td className="max-w-[16rem] truncate py-2 pr-3" title={u.userId}>
                {u.email ?? u.userId}
              </td>
              <td className="py-2 pl-3 text-right tabular-nums text-success">
                {u.topupsUsd > 0 ? usd(u.topupsUsd) : "—"}
              </td>
              <td className="py-2 pl-3 text-right tabular-nums text-muted-foreground">
                {u.promoUsd > 0 ? usd(u.promoUsd) : "—"}
              </td>
              <td className="py-2 pl-3 text-right tabular-nums">{usd(u.spentUsd)}</td>
              <td
                className={`py-2 pl-3 text-right tabular-nums ${u.marginUsd > 0 ? "text-success" : ""}`}
              >
                {usd(u.marginUsd)}
              </td>
              <td className="py-2 pl-3 text-right tabular-nums">{usd(u.balanceUsd)}</td>
              <td className="py-2 pl-3 text-right tabular-nums text-muted-foreground">{u.turns}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PlatformOverview() {
  const [days, setDays] = React.useState(30);
  // SWR keys on the range, so switching `days` swaps the data automatically (no
  // reset effect); keepPreviousData avoids flashing "Counting…" on a range switch.
  const { data: stats, error } = useApiQuery<Stats>(
    adminBillingStatsApi(days),
    undefined,
    { revalidateOnFocus: false, keepPreviousData: true },
  );

  return (
    <section className="space-y-5 rounded-xl border bg-card p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">Platform overview</h2>
          <p className="text-sm text-muted-foreground">
            Across all users. Margin = what users paid for inference in cash (not
            promo credit) minus what char paid providers.
          </p>
        </div>
        <div className="flex gap-1">
          {RANGES.map((r) => (
            <Button
              key={r.days}
              type="button"
              size="sm"
              variant={days === r.days ? "default" : "outline"}
              onClick={() => setDays(r.days)}
            >
              {r.label}
            </Button>
          ))}
        </div>
      </header>

      {error ? (
        <p className="text-sm text-destructive">Couldn’t load stats.</p>
      ) : !stats ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            <StatCard
              label="Money in"
              value={usd(stats.topupsUsd)}
              hint={stats.compedUsd > 0 ? `+ ${usd(stats.compedUsd)} comped` : "top-ups"}
              tone="pos"
            />
            {/* Wallet-ledger debits only, so this is MANAGED inference: BYOK
                turns are a no-op for the wallet and never appear here. The
                (larger) "Inference cost" on Admin → Analytics counts all
                traffic incl. BYOK — different question, not a mismatch. */}
            <StatCard
              label="Spent (revenue)"
              value={usd(stats.spentUsd)}
              hint={
                <>
                  of which promo-funded {usd(stats.promoFundedUsd)}
                  <br />
                  managed inference only — BYOK isn’t billed here
                </>
              }
            />
            <StatCard
              label="Provider cost"
              value={usd(stats.providerCostUsd)}
              hint="paid to providers"
              tone="muted"
            />
            <StatCard
              label="Margin"
              value={usd(stats.marginUsd)}
              hint={`cash revenue (spent − promo-funded) − provider cost · debits before ${PROMO_FUNDED_STAMP_SINCE} carry no promo stamp, count as cash, and overstate margin`}
              tone={stats.marginUsd > 0 ? "pos" : undefined}
            />
            <StatCard
              label="Outstanding credit"
              value={usd(stats.liabilityUsd)}
              hint={`${stats.fundedWallets} funded · all-time`}
            />
            <StatCard label="Refunded" value={usd(stats.refundedUsd)} hint="refunds + chargebacks" />
            <StatCard
              label="Promo granted"
              value={usd(stats.promoGrantedUsd)}
              hint="codes, top-up bonuses, free grants"
            />
            <StatCard
              label="Promo reversed"
              value={usd(stats.promoReversedUsd)}
              hint="expiries + clawbacks"
              tone="muted"
            />
            <StatCard
              label="Promo outstanding"
              value={usd(stats.promoOutstandingUsd)}
              hint="unspent, unexpired · all-time"
            />
          </div>

          <div className="border-t pt-4">
            <h3 className="mb-3 text-sm font-medium">
              Added vs spent ({days === 0 ? "all time" : `last ${days} days`})
            </h3>
            <Chart daily={stats.daily} />
          </div>

          <div className="grid gap-6 border-t pt-4 lg:grid-cols-2">
            <BreakdownTable
              title="Top models by revenue"
              rows={stats.topModels}
              empty="No inference yet."
            />
            <BreakdownTable
              title="Top characters by revenue"
              rows={stats.topCharacters}
              mono
              empty="No inference yet."
            />
          </div>

          <div className="border-t pt-4">
            <h3 className="mb-3 text-sm font-medium">
              Users {days === 0 ? "(all time)" : `(last ${days} days)`} · click a column to sort
            </h3>
            <UsersTable rows={stats.users} />
          </div>
        </>
      )}
    </section>
  );
}
