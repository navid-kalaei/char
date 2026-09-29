"use client";

// Money-out history: day rows (newest first) built from the day×category
// rollup; an expanded day shows its category lines, and an expanded category
// line fetches that cell's individual charges (/api/billing/spend/events).
// Everything here reads wallet_ledger money — token detail appears only inside
// a charge's expanded meta (ledgerDetailRows), and the token/activity log
// remains /settings/usage.

import * as React from "react";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  SpendEventsResponseSchema,
  SpendSummaryResponseSchema,
  type SpendSummaryResponse,
} from "@/lib/validators";
import { SPEND_CATEGORY_LABEL, type SpendCategory } from "@/lib/billing/spend-categories";
import { ledgerDetailRows, ledgerEntryLabel } from "@/lib/billing/ledger-labels";
import { BILLING_SPEND_API, BILLING_SPEND_EVENTS_API } from "@/lib/api-urls";
import { buildSearchParams } from "@/lib/url-params";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  SignedAmount,
  SPEND_WINDOW_DAYS,
  usd,
  usdFine,
  type SpendWindow,
} from "../billing-ui";

interface DayGroup {
  day: string;
  spentUsd: number;
  cells: SpendSummaryResponse["cells"];
}

function groupByDay(cells: SpendSummaryResponse["cells"]): DayGroup[] {
  const map = new Map<string, DayGroup>();
  for (const c of cells) {
    const g = map.get(c.day) ?? { day: c.day, spentUsd: 0, cells: [] };
    g.spentUsd += c.spentUsd;
    g.cells.push(c);
    map.set(c.day, g);
  }
  return [...map.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
}

function fmtDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** The charges behind one day×category cell — fetched only when expanded. */
function CellEvents({ day, category }: { day: string; category: SpendCategory }) {
  const { data, error, mutate } = useApiQuery(
    `${BILLING_SPEND_EVENTS_API}?day=${day}&category=${category}`,
    SpendEventsResponseSchema,
    { revalidateOnFocus: false }
  );
  const [expanded, setExpanded] = React.useState<string | null>(null);
  if (error) {
    return (
      <div className="flex items-center gap-2 py-1 pl-4 text-xs">
        <span className="text-destructive">Couldn't load these charges.</span>
        <button type="button" className="text-primary hover:underline" onClick={() => void mutate()}>
          Retry
        </button>
      </div>
    );
  }
  if (!data) return <p className="py-1 pl-4 text-xs text-muted-foreground">Loading…</p>;
  return (
    <ul className="mb-1 divide-y pl-4 text-xs">
      {data.entries.map((e) => {
        const isOpen = expanded === e.id;
        const details = ledgerDetailRows(e);
        return (
          <li key={e.id}>
            <button
              type="button"
              onClick={() => setExpanded(isOpen ? null : e.id)}
              aria-expanded={isOpen}
              className="flex w-full items-center justify-between gap-3 py-1.5 text-left hover:opacity-80"
            >
              <span className="text-muted-foreground">
                {new Date(e.createdAt).toLocaleTimeString()} · {ledgerEntryLabel(e)}
              </span>
              {/* nowrap: usdFine's "−" must not wrap away from its figure (VT-101). */}
              <span className="shrink-0 whitespace-nowrap tabular-nums">{usdFine(e.amountUsd)}</span>
            </button>
            {isOpen && details.length > 0 ? (
              <dl className="mb-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded bg-muted/40 px-2 py-1.5">
                {details.map(([k, v]) => (
                  <React.Fragment key={k + v}>
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="truncate tabular-nums">{v}</dd>
                  </React.Fragment>
                ))}
              </dl>
            ) : null}
          </li>
        );
      })}
      {data.total > data.entries.length ? (
        <li className="py-1 text-muted-foreground">
          Showing {data.entries.length} of {data.total} charges.
        </li>
      ) : null}
    </ul>
  );
}

export function UsageHistory({ initialDays }: { initialDays: SpendWindow }) {
  const [days, setDays] = React.useState<SpendWindow>(initialDays);
  const [openDay, setOpenDay] = React.useState<string | null>(null);
  const [openCell, setOpenCell] = React.useState<string | null>(null);
  const { data, error, mutate } = useApiQuery(
    `${BILLING_SPEND_API}?days=${days}`,
    SpendSummaryResponseSchema,
    { revalidateOnFocus: false }
  );

  // §11.12: mirror the window into the URL (replaceState — no nav, no scroll).
  function pickWindow(d: SpendWindow) {
    setDays(d);
    const qs = buildSearchParams([{ key: "days", default: "30" }], { days: String(d) });
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }

  if (error) {
    return (
      <div className="space-y-3 rounded-xl border bg-card p-6">
        <p className="text-sm text-destructive">Couldn't load your spending history.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
          Retry
        </Button>
      </div>
    );
  }

  const groups = data ? groupByDay(data.cells) : [];
  const totalUsd = data ? data.categories.reduce((s, c) => s + c.spentUsd, 0) : 0;
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label="Time range" className="flex gap-1">
        {SPEND_WINDOW_DAYS.map((d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={days === d}
            onClick={() => pickWindow(d)}
            className={cn(
              "rounded-full border px-3 py-1 text-sm",
              days === d
                ? "border-primary bg-primary/10 text-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {d} days
          </button>
        ))}
      </div>

      <div className="rounded-xl border bg-card p-4">
        {!data ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">No spending in this period.</p>
        ) : (
          <>
            <p className="mb-2 text-sm text-muted-foreground">
              <span className="font-medium tabular-nums text-foreground">{usd(totalUsd)}</span>{" "}
              spent in the last {days} days.
            </p>
            <ul className="divide-y text-sm">
              {groups.map((g) => {
                const dayOpen = openDay === g.day;
                return (
                  <li key={g.day}>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenDay(dayOpen ? null : g.day);
                        setOpenCell(null);
                      }}
                      aria-expanded={dayOpen}
                      className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:opacity-80"
                    >
                      <span>{fmtDay(g.day)}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {usdFine(g.spentUsd)}
                      </span>
                    </button>
                    {dayOpen ? (
                      <ul className="mb-2 space-y-0.5">
                        {g.cells.map((c) => {
                          const key = `${c.day}:${c.category}`;
                          const cellOpen = openCell === key;
                          return (
                            <li key={key}>
                              <button
                                type="button"
                                onClick={() => setOpenCell(cellOpen ? null : key)}
                                aria-expanded={cellOpen}
                                className="flex w-full items-center justify-between gap-3 rounded px-2 py-1 text-left text-xs hover:bg-muted/40"
                              >
                                <span className="text-muted-foreground">
                                  {SPEND_CATEGORY_LABEL[c.category]} ·{" "}
                                  {c.events === 1 ? "1 charge" : `${c.events} charges`}
                                </span>
                                <span className="tabular-nums">{usdFine(c.spentUsd)}</span>
                              </button>
                              {cellOpen ? <CellEvents day={c.day} category={c.category} /> : null}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
