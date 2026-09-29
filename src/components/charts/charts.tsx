// Dependency-free chart primitives — CSS bars + inline SVG, themed via
// Tailwind tokens. Shared by the admin analytics dashboard and the user
// billing dashboard (extracted from admin/analytics/charts.tsx, which was
// entangled with server-only admin-analytics imports). No chart library.

import type { ReactNode } from "react";
import Link from "next/link";
import { compactCount } from "@/lib/utils";

export function fmtNum(n: number): string {
  return compactCount(n);
}

export function fmtUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 100) return `$${n.toFixed(2)}`;
  return `$${Math.round(n).toLocaleString()}`;
}

export function Breakdown({
  items,
  total,
  emptyLabel = "No data",
}: {
  items: { label: string; value: number }[];
  total: number;
  emptyLabel?: string;
}) {
  const shown = items.filter((i) => i.value > 0);
  if (shown.length === 0 || total === 0) {
    return <p className="text-sm text-muted-foreground">{emptyLabel}</p>;
  }
  return (
    <ul className="space-y-2">
      {shown.map((i, idx) => {
        const pct = Math.round((i.value / total) * 100);
        return (
          <li key={idx}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
              <span className="truncate capitalize">{i.label}</span>
              <span className="shrink-0 tabular-nums">
                {i.value}
                <span className="ml-1 text-xs text-muted-foreground/70">{pct}%</span>
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary/60" style={{ width: `${Math.max(2, pct)}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function Card({
  title,
  subtitle,
  action,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    // min-w-0: a Card is a grid/flex item on every admin page, and its
    // default `min-width: auto` let a wide table's min-content widen the whole
    // track (and the page) instead of engaging the table's own overflow-x-auto.
    <section className={`min-w-0 rounded-xl border p-5 ${className}`}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {subtitle && <p className="mb-3 mt-0.5 text-xs text-muted-foreground">{subtitle}</p>}
      <div className={subtitle ? "" : "mt-3"}>{children}</div>
    </section>
  );
}

export function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border p-4">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

/** Horizontal bar list (top characters / models / distributions). */
export function BarList({
  items,
  emptyLabel = "No data",
}: {
  items: { label: string; value: number; display?: string; note?: string; href?: string }[];
  emptyLabel?: string;
}) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyLabel}</p>;
  }
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <ul className="space-y-2">
      {items.map((i, idx) => {
        const label = i.href ? (
          <Link href={i.href} className="truncate text-primary hover:underline">
            {i.label}
          </Link>
        ) : (
          <span className="truncate">{i.label}</span>
        );
        return (
          <li key={idx}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
              {label}
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {i.display ?? fmtNum(i.value)}
                {i.note ? <span className="ml-1 text-xs text-muted-foreground/70">{i.note}</span> : null}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary/70"
                style={{ width: `${Math.max(2, (i.value / max) * 100)}%` }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** A daily series as LineChart points, with every idle day filled in as 0.
 *  The queries GROUP BY day, so they return only days that have rows, and
 *  LineChart spaces points by INDEX: unfilled, an idle fortnight collapsed into
 *  one straight segment (VT-079). Spans `bounds` (YYYY-MM-DD, inclusive), widened
 *  to the series' own first/last day. An empty series stays empty, so the chart
 *  still says "No data in range". Labels are MM-DD. */
export function fillDailySeries(
  series: { day: string; value: number }[],
  bounds: { from?: string; to?: string } = {}
): { label: string; value: number }[] {
  const first = series[0]?.day;
  const last = series.at(-1)?.day;
  if (!first || !last) return [];
  const from = bounds.from && bounds.from < first ? bounds.from : first;
  const to = bounds.to && bounds.to > last ? bounds.to : last;
  const byDay = new Map(series.map((p) => [p.day, p.value]));
  const out: { label: string; value: number }[] = [];
  for (const d = new Date(`${from}T00:00:00Z`); ; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    if (day > to) break;
    out.push({ label: day.slice(5), value: byDay.get(day) ?? 0 });
  }
  return out;
}

/** Simple SVG line chart for a daily series. */
export function LineChart({
  points,
  fmt = fmtNum,
  height = 140,
}: {
  points: { label: string; value: number }[];
  fmt?: (n: number) => string;
  height?: number;
}) {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) {
    return <p className="text-sm text-muted-foreground">No data in range</p>;
  }
  const w = 600;
  const h = height;
  const pad = { l: 6, r: 6, t: 10, b: 18 };
  const max = Math.max(...points.map((p) => p.value), 1);
  const innerW = w - pad.l - pad.r;
  const innerH = h - pad.t - pad.b;
  const x = (i: number) =>
    pad.l + (points.length === 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
  const y = (v: number) => pad.t + innerH - (v / max) * innerH;
  const line = points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ");
  const area = `${pad.l},${pad.t + innerH} ${line} ${x(points.length - 1)},${pad.t + innerH}`;
  const peak = points.reduce((a, b) => (b.value > a.value ? b : a), first);
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" preserveAspectRatio="none" role="img">
        <polygon points={area} className="fill-primary/10" />
        <polyline points={line} className="fill-none stroke-primary" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
        <span>{first.label}</span>
        <span>peak {fmt(peak.value)}</span>
        <span>{last.label}</span>
      </div>
    </div>
  );
}

