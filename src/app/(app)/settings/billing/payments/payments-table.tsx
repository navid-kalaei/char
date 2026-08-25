"use client";

// The money-in record: paginated non-debit ledger rows (each expandable into
// its meta detail via ledgerDetailRows) plus a strip of recent unfinished/
// failed top-up attempts. Read from /api/billing/payments.

import * as React from "react";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { PaymentsResponseSchema } from "@/lib/validators";
import { ledgerDetailRows, ledgerEntryLabel } from "@/lib/billing/ledger-labels";
import { BILLING_PAYMENTS_API } from "@/lib/api-urls";
import { Button } from "@/components/ui/button";
import { SignedAmount, usd } from "../billing-ui";

const PAGE_SIZE = 50;

const ATTEMPT_LABEL: Record<"pending" | "failed" | "expired", string> = {
  pending: "Pending",
  failed: "Failed",
  expired: "Expired",
};

export function PaymentsTable() {
  const [offset, setOffset] = React.useState(0);
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const { data, error, mutate } = useApiQuery(
    `${BILLING_PAYMENTS_API}?limit=${PAGE_SIZE}&offset=${offset}`,
    PaymentsResponseSchema,
    { revalidateOnFocus: false }
  );

  // Rule 13: a failed load is its own state, never "no payments".
  if (error) {
    return (
      <div className="space-y-3 rounded-xl border bg-card p-6">
        <p className="text-sm text-destructive">Couldn't load your payment history.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
          Retry
        </Button>
      </div>
    );
  }
  if (!data) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  const pageEnd = Math.min(offset + PAGE_SIZE, data.total);
  return (
    <div className="space-y-4">
      {data.attempts.length > 0 ? (
        <div className="rounded-xl border bg-card p-4">
          <h3 className="text-sm font-medium">Recent attempts</h3>
          <p className="mb-2 text-xs text-muted-foreground">
            Started but not completed — a finished payment appears in the list below.
          </p>
          <ul className="divide-y text-sm">
            {data.attempts.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                <span className="text-muted-foreground">
                  {new Date(a.createdAt).toLocaleString()} · {a.provider}
                </span>
                <span className="flex items-center gap-3">
                  <span className="tabular-nums">{usd(a.amountUsd)}</span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-xs ${
                      a.status === "failed" ? "text-destructive" : "text-muted-foreground"
                    }`}
                  >
                    {ATTEMPT_LABEL[a.status]}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="rounded-xl border bg-card p-4">
        {data.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payments yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {data.entries.map((e) => {
              const isOpen = expanded === e.id;
              const details = ledgerDetailRows(e);
              return (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => setExpanded(isOpen ? null : e.id)}
                    aria-expanded={isOpen}
                    className="flex w-full items-center justify-between gap-4 py-2.5 text-left hover:opacity-80"
                  >
                    <span className="text-muted-foreground">
                      {new Date(e.createdAt).toLocaleString()} ·{" "}
                      <span className="text-foreground">{ledgerEntryLabel(e)}</span>
                    </span>
                    <span className="flex items-center gap-3">
                      <SignedAmount amountUsd={e.amountUsd} />
                      <span className="text-xs text-muted-foreground">
                        {usd(e.balanceAfterUsd)}
                      </span>
                    </span>
                  </button>
                  {isOpen ? (
                    <dl className="mb-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-muted/40 px-3 py-2 text-xs">
                      {details.length === 0 ? (
                        <dd className="col-span-2 text-muted-foreground">No further detail.</dd>
                      ) : (
                        details.map(([k, v]) => (
                          <React.Fragment key={k + v}>
                            <dt className="text-muted-foreground">{k}</dt>
                            <dd className="truncate tabular-nums">{v}</dd>
                          </React.Fragment>
                        ))
                      )}
                      {e.receiptUrl ? (
                        <>
                          <dt className="text-muted-foreground">Receipt</dt>
                          <dd>
                            <a
                              href={e.receiptUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-primary hover:underline"
                            >
                              View receipt
                            </a>
                          </dd>
                        </>
                      ) : null}
                    </dl>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {data.total > PAGE_SIZE ? (
          <div className="mt-3 flex items-center justify-between text-sm">
            <span className="text-muted-foreground">
              {data.total === 0 ? "0" : `${offset + 1}–${pageEnd}`} of {data.total}
            </span>
            <span className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                Newer
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pageEnd >= data.total}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                Older
              </Button>
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
