"use client";

// Payment-rails health: per rail — configured / switched off, last webhook, last snapshot
// export, and the LIVE drift count. Drifts are INCIDENTS (our books disagree
// with the provider's), so they render destructive and expand via native
// <details> — no state, no timers.

import { StatusBadge } from "@/components/ui/status-badge";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { formatRelativeTime } from "@/lib/relative-time";
import type { ProvidersResponse } from "@/app/api/admin/billing/providers/route";
import type { ProviderDrift } from "@/lib/billing/provider-reconcile";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { ADMIN_BILLING_PROVIDERS_API } from "@/lib/api-urls";

function usd(micro: number): string {
  return `$${(micro / MICRO_PER_USD).toFixed(2)}`;
}

function ago(iso: string | null): React.ReactNode {
  if (!iso) return "never";
  return (
    <span suppressHydrationWarning>{formatRelativeTime(new Date(iso).getTime())}</span>
  );
}

function driftLine(d: ProviderDrift): string {
  switch (d.kind) {
    case "settled_uncredited":
      return `Settled at ${d.provider} but never credited: ${d.externalId} (${usd(d.amountMicro)})`;
    case "amount_mismatch":
      return `Amount mismatch on ${d.externalId}: provider ${usd(d.providerMicro)} vs local ${usd(d.localMicro)}`;
    case "unknown_at_provider":
      return `Credited locally but unknown at ${d.provider}: ${d.providerRef}`;
    default: {
      const never: never = d;
      return String(never);
    }
  }
}

export function PaymentRails() {
  const { data, error } = useApiQuery<ProvidersResponse>(ADMIN_BILLING_PROVIDERS_API, undefined, {
    revalidateOnFocus: false,
  });

  return (
    <section className="space-y-4 rounded-xl border bg-card p-6">
      <div>
        <h2 className="text-lg font-semibold">Payment rails</h2>
        <p className="text-sm text-muted-foreground">
          Per-rail health: webhook liveness, snapshot exports, and drift between
          our books and the provider’s records. Any drift is an incident.
        </p>
      </div>

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          Couldn’t load rail health.
        </p>
      ) : !data ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : data.providers.length === 0 ? (
        <p className="text-sm text-muted-foreground">No payment rails registered.</p>
      ) : (
        <ul className="space-y-3">
          {data.providers.map((p) => (
            <li key={p.provider} className="rounded-lg border p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium capitalize">{p.provider}</span>
                <StatusBadge variant={p.configured ? "active" : "warning"} size="xs">
                  {p.configured ? "Configured" : "Not configured"}
                </StatusBadge>
                {/* Keyed but not listed in CHAR_PAYMENT_RAILS: in-flight payments
                    still settle, no new top-up can start. */}
                {p.configured && !p.active ? (
                  <StatusBadge variant="info" size="xs">
                    Switched off
                  </StatusBadge>
                ) : null}
                <StatusBadge variant={p.driftCount === 0 ? "active" : "error"} size="xs">
                  {p.driftCount === 0 ? "No drift" : `${p.driftCount} drift${p.driftCount === 1 ? "" : "s"}`}
                </StatusBadge>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-xs text-muted-foreground sm:grid-cols-3">
                <div className="flex justify-between gap-2 sm:block">
                  <dt>Last webhook</dt>
                  <dd className="text-foreground">{ago(p.lastWebhookAt)}</dd>
                </div>
                <div className="flex justify-between gap-2 sm:block">
                  <dt>Last export</dt>
                  <dd className="text-foreground">{ago(p.lastExportAt)}</dd>
                </div>
                <div className="flex justify-between gap-2 sm:block">
                  <dt>Snapshots</dt>
                  <dd className="text-foreground tabular-nums">{p.snapshotCount}</dd>
                </div>
              </dl>
              {p.driftCount > 0 ? (
                <details className="mt-3">
                  <summary className="cursor-pointer text-sm font-medium text-destructive">
                    Show drifts
                  </summary>
                  <ul className="mt-2 space-y-1.5">
                    {p.drifts.map((d, i) => (
                      <li
                        key={i}
                        className="border-l-2 border-destructive pl-3 text-xs text-foreground"
                      >
                        {driftLine(d)}
                      </li>
                    ))}
                  </ul>
                  {p.driftCount > p.drifts.length ? (
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      Showing the first {p.drifts.length} of {p.driftCount}.
                    </p>
                  ) : null}
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
