import type { ReactNode } from "react";
import Link from "next/link";

// Dependency-free, server-rendered charts for the admin analytics dashboard.
// No chart library — just CSS bars and inline SVG. Themed via Tailwind tokens.

export function fmtNum(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function fmtUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 100) return `$${n.toFixed(2)}`;
  return `$${Math.round(n).toLocaleString()}`;
}

export function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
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
    <section className={`rounded-xl border p-5 ${className}`}>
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
  if (points.length === 0) {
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
  const peak = points.reduce((a, b) => (b.value > a.value ? b : a), points[0]);
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" preserveAspectRatio="none" role="img">
        <polygon points={area} className="fill-primary/10" />
        <polyline points={line} className="fill-none stroke-primary" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
        <span>{points[0].label}</span>
        <span>peak {fmt(peak.value)}</span>
        <span>{points[points.length - 1].label}</span>
      </div>
    </div>
  );
}

/** Stacked horizontal bar (for demographic breakdowns within one character). */
export function StackedBar({
  segments,
}: {
  segments: { label: string; value: number; className: string }[];
}) {
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  return (
    <div>
      <div className="flex h-3 overflow-hidden rounded-full bg-muted">
        {segments
          .filter((s) => s.value > 0)
          .map((s, i) => (
            <div
              key={i}
              className={s.className}
              style={{ width: `${(s.value / total) * 100}%` }}
              title={`${s.label}: ${s.value}`}
            />
          ))}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
        {segments
          .filter((s) => s.value > 0)
          .map((s, i) => (
            <span key={i} className="inline-flex items-center gap-1">
              <span className={`inline-block h-2 w-2 rounded-sm ${s.className}`} />
              {s.label} {s.value}
            </span>
          ))}
      </div>
    </div>
  );
}
