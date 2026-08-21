import type { ReactNode } from "react";
import { compactCount } from "@/lib/utils";
import Link from "next/link";
import type { UserSlice } from "@/lib/analytics/admin-analytics";
import { adminUserUrl } from "@/lib/app-urls";

// Dependency-free, server-rendered charts for the admin analytics dashboard.
// No chart library — just CSS bars and inline SVG. Themed via Tailwind tokens.

export function fmtNum(n: number): string {
  return compactCount(n);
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

/** Coarse "x ago" for a ms timestamp (0/absent → "—"). */
function fmtAgo(ms: number): string {
  if (!ms) return "—";
  const diff = Date.now() - ms;
  if (diff < 60_000) return "just now";
  const m = Math.floor(diff / 60_000);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  try {
    // UTC-pinned: server component, so an omitted `timeZone` silently renders
    // the container's clock. No visible marker here — this branch is a >30-day
    // coarse label ("Jul 3") where a suffix would be noise, and the day boundary
    // now at least agrees with the UTC-bucketed rows it labels.
    return new Date(ms).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return `${d}d ago`;
  }
}

/**
 * Categorical breakdown (gender, age, …): each row shows its share of the
 * total as count + percentage + a proportional bar — far clearer than a single
 * stacked bar when you want the actual numbers.
 */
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

// The rows this table renders are exactly the analytics query's slices.
type TopUser = UserSlice;

/** Top-users table: who, how many sessions, share of inferences, tokens, recency. */
export function TopUsersTable({
  users,
  totalRequests,
  emptyLabel = "No users in range",
}: {
  users: TopUser[];
  totalRequests: number;
  emptyLabel?: string;
}) {
  if (users.length === 0) return <p className="text-sm text-muted-foreground">{emptyLabel}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
          <tr>
            <th className="w-8 py-2 pr-2 font-medium">#</th>
            <th className="py-2 pr-2 font-medium">User</th>
            <th className="py-2 px-3 text-right font-medium">Sessions</th>
            <th className="py-2 px-3 text-right font-medium">Inferences</th>
            <th className="py-2 px-3 text-right font-medium">Tokens</th>
            <th className="py-2 pl-3 text-right font-medium">Last seen</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {users.map((u, i) => {
            const pct = totalRequests ? Math.round((u.requests / totalRequests) * 100) : 0;
            return (
              <tr key={u.userRef ?? `${i}`} className="hover:bg-muted/20">
                <td className="py-2.5 pr-2 text-xs tabular-nums text-muted-foreground/60">{i + 1}</td>
                <td className="py-2.5 pr-2">
                  {/* A deleted account has no ref, so there is nowhere to link:
                      render the label rather than a URL that would 404. */}
                  {u.userRef ? (
                    <Link
                      href={adminUserUrl(u.userRef)}
                      className="block max-w-[260px] truncate font-medium text-primary hover:underline"
                    >
                      {u.email ?? u.userRef}
                    </Link>
                  ) : (
                    <span className="block max-w-[260px] truncate text-muted-foreground">
                      {u.email ?? "deleted account"}
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums">{u.sessions}</td>
                <td className="py-2.5 px-3 text-right tabular-nums">
                  {fmtNum(u.requests)}
                  <span className="ml-1.5 text-xs text-muted-foreground/70">{pct}%</span>
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums text-muted-foreground">{fmtNum(u.tokens)}</td>
                <td className="py-2.5 pl-3 text-right text-muted-foreground">{fmtAgo(u.lastAtMs)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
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
