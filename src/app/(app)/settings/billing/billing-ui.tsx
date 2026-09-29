// Shared presentational bits for the billing pages (overview, payments,
// usage) — extracted from billing-form.tsx so the record pages don't re-derive
// them. Pure render, no data fetching.

import type * as React from "react";

export function Section({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-6">
      <header className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{title}</h2>
          {description ? (
            <p className="text-sm text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action}
      </header>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

export function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

/** More precise money for tiny per-token debits (e.g. −$0.0043). */
export function usdFine(n: number): string {
  const sign = n < 0 ? "−" : "";
  const abs = Math.abs(n);
  const digits = abs > 0 && abs < 0.01 ? 4 : 2;
  return `${sign}$${abs.toFixed(digits)}`;
}

/** `+$5.00` / `−$0.0043` with the ledger's sign colouring. One unbreakable
 *  token that never gives up width: beside a two-word label ("Studio reply")
 *  on a phone, the sign wrapped away from its figure (VT-101). */
export function SignedAmount({ amountUsd }: { amountUsd: number }) {
  return (
    <span
      className={`shrink-0 whitespace-nowrap tabular-nums ${amountUsd >= 0 ? "text-success" : "text-foreground"}`}
    >
      {amountUsd >= 0 ? "+" : "−"}
      {usdFine(Math.abs(amountUsd)).replace("−", "")}
    </span>
  );
}

/** The spending-history window options (URL `?days=`). Lives HERE, not in the
 *  "use client" history component: a client module's exports are component
 *  proxies in RSC context, so a plain value imported from one into a server
 *  page is not the array (real bug, caught in the browse pass). */
export const SPEND_WINDOW_DAYS = [30, 90] as const;
export type SpendWindow = (typeof SPEND_WINDOW_DAYS)[number];
