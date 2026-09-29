import type { ReactNode } from "react";
import Link from "next/link";
import type { Range } from "@/lib/analytics/admin-analytics";
import { MS_PER_DAY, displayNowMs } from "@/lib/now";
import { buildSearchParams } from "@/lib/url-params";

export const RANGES = [
  { key: "7d", label: "7 days", days: 7 },
  { key: "30d", label: "30 days", days: 30 },
  { key: "90d", label: "90 days", days: 90 },
  { key: "all", label: "All time", days: null as number | null },
];

export function rangeFromKey(key: string): { key: string; range: Range } {
  // RANGES[1] (the 30d default) is a static literal, so `r` is never truly
  // undefined; the guard just satisfies noUncheckedIndexedAccess.
  const r = RANGES.find((x) => x.key === key) ?? RANGES[1];
  if (!r) return { key: "30d", range: { from: null, to: null } };
  return { key: r.key, range: { from: r.days ? new Date(displayNowMs() - r.days * MS_PER_DAY) : null, to: null } };
}

export function firstParam(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

/** Build `base?k=v&…`, dropping empty/undefined values. A thin wrapper over the
 *  ONE serializer (§8.10) rather than a fifth copy of it. */
export function qs(base: string, params: Record<string, string | number | undefined>): string {
  const s = buildSearchParams(
    Object.keys(params).map((key) => ({ key })),
    params,
  );
  return s ? `${base}?${s}` : base;
}

export function RangeSelector({
  current,
  makeHref,
}: {
  current: string;
  makeHref: (rangeKey: string) => string;
}) {
  return (
    <div className="flex items-center gap-1 rounded-lg border p-1">
      {RANGES.map((r) => (
        <Link
          key={r.key}
          href={makeHref(r.key)}
          className={`rounded-md px-3 py-1 text-sm ${
            r.key === current ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {r.label}
        </Link>
      ))}
    </div>
  );
}

export interface Column<T> {
  key: string;
  label: string;
  align?: "left" | "right";
  sortable?: boolean;
  render: (row: T) => ReactNode;
}

/**
 * Server-rendered sortable + paginated table for the analytics drill-down list
 * pages. Sort/pagination are link-driven; search is a no-JS GET form. `hidden`
 * carries the params to preserve across a search submit (range, sort, dir).
 */
export function AnalyticsTable<T>({
  columns,
  rows,
  sort,
  dir,
  page,
  pageSize,
  total,
  q,
  hidden,
  makeHref,
  rowHref,
  searchPlaceholder,
}: {
  columns: Column<T>[];
  rows: T[];
  sort: string;
  dir: "asc" | "desc";
  page: number;
  pageSize: number;
  total: number;
  q: string;
  hidden: Record<string, string>;
  makeHref: (o: Partial<{ q: string; sort: string; dir: string; page: number }>) => string;
  rowHref?: (row: T) => string;
  searchPlaceholder?: string;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <form method="get" className="flex items-center gap-2">
          {Object.entries(hidden).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <input
            name="q"
            defaultValue={q}
            placeholder={searchPlaceholder ?? "Search…"}
            className="w-64 max-w-full rounded-md border bg-background px-3 py-1.5 text-base sm:text-sm"
          />
        </form>
        <span className="ml-auto text-xs text-muted-foreground">
          {total === 0 ? "No matches" : `${from}–${to} of ${total}`}
        </span>
      </div>
      {/* Phones (<sm): one card per row, each column as a label/value line —
          the table side-scrolls on a phone otherwise. Tablet and up get the
          table, whose headers are the ONLY sort control: switching at `lg`
          left a 744px tablet with no way to sort (VT-080). Admin supports
          desktop and tablet, not phones (owner, 2026-09-29). */}
      <ul className="space-y-2 sm:hidden">
        {rows.map((row, i) => {
          const href = rowHref?.(row);
          return (
            <li key={i} className="rounded-xl border p-4">
              {columns.map((c, ci) => (
                <div key={c.key} className="flex justify-between gap-3 py-0.5 text-sm">
                  <span className="text-muted-foreground">{c.label}</span>
                  <span className={c.align === "right" ? "tabular-nums" : "text-right"}>
                    {ci === 0 && href ? (
                      <Link href={href} className="text-primary hover:underline">
                        {c.render(row)}
                      </Link>
                    ) : (
                      c.render(row)
                    )}
                  </span>
                </div>
              ))}
            </li>
          );
        })}
        {rows.length === 0 && (
          <li className="rounded-xl border px-4 py-10 text-center text-sm text-muted-foreground">
            No data.
          </li>
        )}
      </ul>

      <div className="hidden overflow-x-auto rounded-xl border sm:block">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              {columns.map((c) => {
                const active = sort === c.key;
                const nextDir = active && dir === "desc" ? "asc" : "desc";
                return (
                  <th key={c.key} className={`px-4 py-3 font-medium ${c.align === "right" ? "text-right" : "text-left"}`}>
                    {c.sortable ? (
                      <Link
                        href={makeHref({ sort: c.key, dir: nextDir, page: 1 })}
                        className={`inline-flex items-center gap-1 hover:text-foreground ${active ? "text-foreground" : ""}`}
                      >
                        {c.label}
                        <span className="text-[10px] leading-none">{active ? (dir === "asc" ? "▲" : "▼") : "↕"}</span>
                      </Link>
                    ) : (
                      c.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row, i) => {
              const href = rowHref?.(row);
              return (
                <tr key={i} className={href ? "hover:bg-muted/30" : ""}>
                  {columns.map((c, ci) => (
                    <td key={c.key} className={`px-4 py-3 ${c.align === "right" ? "text-right tabular-nums" : ""}`}>
                      {ci === 0 && href ? (
                        <Link href={href} className="text-primary hover:underline">
                          {c.render(row)}
                        </Link>
                      ) : (
                        c.render(row)
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  No data.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {totalPages > 1 && (
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            Page {page} of {totalPages}
          </span>
          <div className="flex gap-2">
            <Link
              href={makeHref({ page: Math.max(1, page - 1) })}
              aria-disabled={page <= 1}
              className={`rounded-md border px-3 py-1 text-sm ${page <= 1 ? "pointer-events-none opacity-40" : "hover:bg-muted/50"}`}
            >
              ← Prev
            </Link>
            <Link
              href={makeHref({ page: Math.min(totalPages, page + 1) })}
              aria-disabled={page >= totalPages}
              className={`rounded-md border px-3 py-1 text-sm ${page >= totalPages ? "pointer-events-none opacity-40" : "hover:bg-muted/50"}`}
            >
              Next →
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
