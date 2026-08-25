"use client";

// The overview's "where did my money go" card: 30-day daily spend line +
// spend-by-category bars, read from /api/billing/spend (wallet_ledger — the
// money truth; usage_event costs are COGS and never shown here).

import * as React from "react";
import Link from "next/link";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { SpendSummaryResponseSchema, type SpendSummaryResponse } from "@/lib/validators";
import { SPEND_CATEGORY_LABEL } from "@/lib/billing/spend-categories";
import { BILLING_SPEND_API } from "@/lib/api-urls";
import { BILLING_USAGE_PATH } from "@/lib/app-urls";
import { LineChart, BarList, fmtUsd } from "@/components/charts/charts";
import { Button } from "@/components/ui/button";
import { Section, usd } from "./billing-ui";

const WINDOW_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The rollup skips empty days; the chart needs the full window or a quiet
 *  week visually collapses. Days are UTC (the server buckets in UTC). */
function fillDays(daily: SpendSummaryResponse["daily"]): { label: string; value: number }[] {
  const byDay = new Map(daily.map((d) => [d.day, d.spentUsd]));
  const out: { label: string; value: number }[] = [];
  const today = new Date();
  for (let i = WINDOW_DAYS - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * MS_PER_DAY);
    const key = d.toISOString().slice(0, 10);
    out.push({
      label: d.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }),
      value: byDay.get(key) ?? 0,
    });
  }
  return out;
}

export function SpendOverview() {
  const { data, error, mutate } = useApiQuery(
    `${BILLING_SPEND_API}?days=${WINDOW_DAYS}`,
    SpendSummaryResponseSchema,
    { revalidateOnFocus: false }
  );

  // Rule 13: a failed load is its own state — never an empty "$0.00" chart.
  if (error) {
    return (
      <Section title="Spending">
        <p className="text-sm text-destructive">Couldn't load your spending summary.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
          Retry
        </Button>
      </Section>
    );
  }
  if (!data) {
    return (
      <Section title="Spending">
        <p className="text-sm text-muted-foreground">Loading…</p>
      </Section>
    );
  }

  const totalUsd = data.categories.reduce((s, c) => s + c.spentUsd, 0);
  return (
    <Section
      title="Spending"
      description={`Last ${data.sinceDays} days`}
      action={
        <Link href={BILLING_USAGE_PATH} className="text-sm text-primary hover:underline">
          Full history
        </Link>
      }
    >
      {totalUsd === 0 ? (
        <p className="text-sm text-muted-foreground">No spending in this period.</p>
      ) : (
        <>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums">{usd(totalUsd)}</span>
            <span className="text-sm text-muted-foreground">spent</span>
          </div>
          <LineChart points={fillDays(data.daily)} fmt={fmtUsd} height={120} />
          <BarList
            items={data.categories.map((c) => ({
              label: SPEND_CATEGORY_LABEL[c.category],
              value: c.spentUsd,
              display: fmtUsd(c.spentUsd),
              note: `${c.events} ${c.events === 1 ? "charge" : "charges"}`,
            }))}
          />
        </>
      )}
    </Section>
  );
}
