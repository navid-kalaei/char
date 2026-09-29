import type { ReactNode } from "react";
// The shared primitives moved to components/charts (user billing dashboard
// uses them too); re-exported so this module keeps its one import surface.
export { fmtNum, fmtUsd, Breakdown, Card, StatCard, BarList, LineChart, fillDailySeries } from "@/components/charts/charts";
import { fmtNum } from "@/components/charts/charts";
import Link from "next/link";
import type { UserSlice } from "@/lib/analytics/admin-analytics";
import { adminUserUrl } from "@/lib/app-urls";
import { displayNowMs } from "@/lib/now";

// Dependency-free, server-rendered charts for the admin analytics dashboard.
// No chart library — just CSS bars and inline SVG. Themed via Tailwind tokens.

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
  const diff = displayNowMs() - ms;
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
