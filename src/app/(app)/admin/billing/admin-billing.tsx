"use client";

import * as React from "react";
import { ApiError, apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { AdminUnlocks } from "./admin-unlocks";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { normalizeQuery, SEARCH_DEBOUNCE_MS } from "@/lib/search-terms";
import { ledgerDetailRows, ledgerEntryLabel } from "@/lib/billing/ledger-labels";
import type { DriftRow, IntegrityResponse } from "@/app/api/admin/billing/integrity/route";
import {
  ADMIN_BILLING_INTEGRITY_API,
  adminUserBillingApi,
  adminUserPaymentsApi,
  adminUserSearchApi,
  adminUserSpendApi,
} from "@/lib/api-urls";
import {
  AdminAdjustResponseSchema,
  AdminUserBillingResponseSchema,
  AdminUserSearchResponseSchema,
  PaymentsResponseSchema,
  SPEND_WINDOWS,
  SpendSummaryResponseSchema,
  type AdminUserBillingResponse,
  type AdminUserOption,
  type SpendSummaryResponse,
  type SpendWindow,
} from "@/lib/validators";
import { SPEND_CATEGORY_LABEL } from "@/lib/billing/spend-categories";
import { BarList, LineChart, fmtUsd } from "@/components/charts/charts";

// Wire shapes come from the shared schemas (rule 11) — no hand-typed copies.
type Detail = AdminUserBillingResponse;

function usd(n: number): string {
  const sign = n < 0 ? "−" : "";
  return `${sign}$${Math.abs(n).toFixed(2)}`;
}

/** More precise money for tiny per-token debits (e.g. −$0.0043). */
function usdFine(n: number): string {
  const sign = n < 0 ? "−" : "";
  const abs = Math.abs(n);
  const digits = abs > 0 && abs < 0.01 ? 4 : 2;
  return `${sign}$${abs.toFixed(digits)}`;
}

const QUICK = [5, 10, 25, 50];


/** Type-to-search account picker. Searches EVERY user on the server (email,
 * name or ref — `GET /api/admin/users/search`), debounced; SWR keys on the full
 * URL, so a slow response for an earlier query can never replace a newer one. */
function UserCombobox({
  value,
  onChange,
}: {
  value: AdminUserOption | null;
  onChange: (u: AdminUserOption) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const boxRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onDocClick);
    return () => document.removeEventListener("pointerdown", onDocClick);
  }, []);

  const typed = normalizeQuery(query);
  const q = normalizeQuery(useDebouncedValue(query, SEARCH_DEBOUNCE_MS));
  const { data, error, isValidating, mutate } = useApiQuery(
    open && q ? adminUserSearchApi(q) : null,
    AdminUserSearchResponseSchema,
    { revalidateOnFocus: false },
  );
  // Only list results for what is in the box right now — never the previous
  // query's rows during the debounce window, where Enter would pick a stale one.
  const settled = q === typed;
  const matches = settled ? (data?.items ?? []) : [];

  function choose(u: AdminUserOption) {
    onChange(u);
    setQuery("");
    setOpen(false);
  }

  let status: React.ReactNode = null;
  if (!typed) status = "Type an email, name, or id.";
  else if (settled && error && !isValidating) {
    // Rule 13: a failed search is its own state — never "No users match".
    status = (
      <span role="alert" className="flex items-center justify-between gap-2 text-destructive">
        Couldn’t search.
        <Button variant="outline" size="sm" onClick={() => void mutate()}>
          Retry
        </Button>
      </span>
    );
  } else if (!settled || !data) status = "Searching…";
  else if (matches.length === 0) status = "No users match.";

  return (
    <div ref={boxRef} className="relative max-w-md">
      <Input
        value={open ? query : value?.email ?? ""}
        placeholder="Search by email, name, or id…"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onFocus={() => {
          setOpen(true);
          setQuery("");
          setActive(0);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, matches.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            const pick = matches[active];
            if (!pick) return;
            e.preventDefault();
            choose(pick);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
      />
      {open ? (
        <ul className="absolute z-50 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-card py-1 shadow-lg">
          {status ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">{status}</li>
          ) : (
            matches.map((u, i) => (
              <li key={u.id}>
                <button
                  type="button"
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(u)}
                  className={`flex w-full flex-col items-start px-3 py-2 text-left text-sm ${
                    i === active ? "bg-accent" : ""
                  } ${u.id === value?.id ? "font-medium" : ""}`}
                >
                  <span className="truncate">{u.email}</span>
                  {u.name ? (
                    <span className="truncate text-xs text-muted-foreground">{u.name}</span>
                  ) : null}
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "pos";
}) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={`text-xl font-semibold tabular-nums ${tone === "pos" ? "text-success" : ""}`}>
        {value}
      </div>
      {sub ? <div className="text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

function Section({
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
    <section className="space-y-4 rounded-xl border bg-card p-6">
      <header className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{title}</h2>
          {description ? (
            <p className="text-sm text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

// The route's own response type — imported, not re-typed (`import type` is
// erased, so no server code ships to the client).
type Drift = DriftRow;
type Integrity = IntegrityResponse;

/**
 * The wallet's core correctness property, surfaced: cached balance ==
 * SUM(ledger) for every wallet. Drift means a balance write escaped the ledger
 * transaction — money mis-stated — so "couldn't load" must NEVER render as "all
 * clean" (fragility guard #7); the two states are separate branches below.
 *
 * The scan is O(ledger rows), so it runs once per mount (no focus revalidation)
 * and is refreshed explicitly. The daily `billing:integrity` cron is the real
 * backstop; this panel is the human read of it.
 */
function LedgerIntegrity() {
  const { data, error: loadError, isLoading, isValidating, mutate } = useApiQuery<Integrity>(
    ADMIN_BILLING_INTEGRITY_API,
    undefined,
    { revalidateOnFocus: false },
  );

  return (
    <Section
      title="Ledger integrity"
      description="Every wallet's cached balance must equal the sum of its append-only ledger. A mismatch means a balance write escaped the ledger transaction — investigate before touching credit."
      action={
        <Button variant="outline" size="sm" onClick={() => void mutate()} disabled={isValidating}>
          {isValidating ? "Checking…" : "Re-check"}
        </Button>
      }
    >
      {loadError ? (
        <p className="text-sm text-destructive" role="alert">
          Couldn’t run the integrity check — this is NOT a clean result. Retry, and if it keeps
          failing check the database.
        </p>
      ) : !data && isLoading ? (
        <p className="text-sm text-muted-foreground">Checking every wallet against its ledger…</p>
      ) : data ? (
        <>
          <div className="flex flex-wrap gap-8">
            <Stat label="Wallets checked" value={String(data.checked)} />
            <div>
              <div className="text-xs uppercase tracking-wide text-muted-foreground">Drifted</div>
              <div
                className={`text-xl font-semibold tabular-nums ${
                  data.driftedCount > 0 ? "text-destructive" : "text-success"
                }`}
              >
                {data.driftedCount}
              </div>
              <div className="text-xs text-muted-foreground">
                {data.driftedCount > 0 ? "balance ≠ ledger" : "balance = ledger"}
              </div>
            </div>
          </div>

          {data.driftedCount === 0 ? (
            <p className="text-sm text-muted-foreground">
              All {data.checked} wallet{data.checked === 1 ? "" : "s"} reconcile with their ledger.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[560px] text-sm">
                <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">User</th>
                    <th className="px-4 py-2 text-right font-medium">Cached balance</th>
                    <th className="px-4 py-2 text-right font-medium">Ledger sum</th>
                    <th className="px-4 py-2 text-right font-medium">Delta</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {data.drifted.map((d) => (
                    <tr key={d.userId} className="hover:bg-muted/20">
                      <td className="px-4 py-2 break-all">{d.email ?? d.userId}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{usdFine(d.cachedUsd)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{usdFine(d.summedUsd)}</td>
                      <td className="px-4 py-2 text-right tabular-nums text-destructive">
                        {d.deltaUsd >= 0 ? "+" : ""}
                        {usdFine(d.deltaUsd)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {data.driftedCount > data.drifted.length ? (
                <p className="border-t px-4 py-2 text-xs text-muted-foreground">
                  Showing {data.drifted.length} of {data.driftedCount}. See the{" "}
                  <code className="font-mono">wallet-balance-drift</code> alerts for the rest.
                </p>
              ) : null}
            </div>
          )}
        </>
      ) : null}
    </Section>
  );
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The rollup skips empty days; the chart needs the full window or a quiet
 *  week visually collapses. Days are UTC (the server buckets in UTC). Same
 *  fill as the user dashboard's SpendOverview, parameterized by window. */
function fillDays(
  daily: SpendSummaryResponse["daily"],
  windowDays: number
): { label: string; value: number }[] {
  const byDay = new Map(daily.map((d) => [d.day, d.spentUsd]));
  const out: { label: string; value: number }[] = [];
  const today = new Date();
  for (let i = windowDays - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * MS_PER_DAY);
    const key = d.toISOString().slice(0, 10);
    out.push({
      label: d.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }),
      value: byDay.get(key) ?? 0,
    });
  }
  return out;
}

/** The selected account's spend picture — the admin twin of the user
 *  dashboard's SpendOverview, fed by /api/admin/users/[id]/spend. */
function AdminSpend({ userRef }: { userRef: string }) {
  const [days, setDays] = React.useState<SpendWindow>(30);
  const { data, error, mutate } = useApiQuery(
    `${adminUserSpendApi(userRef)}?days=${days}`,
    SpendSummaryResponseSchema,
    { revalidateOnFocus: false }
  );
  const toggle = (
    <div className="flex gap-1">
      {SPEND_WINDOWS.map((w) => (
        <Button
          key={w}
          type="button"
          size="sm"
          variant={days === w ? "default" : "outline"}
          onClick={() => setDays(w)}
        >
          {w}d
        </Button>
      ))}
    </div>
  );
  // Rule 13: a failed load is its own state — never an empty "$0.00" chart.
  if (error) {
    return (
      <Section title="Spending" action={toggle}>
        <p className="text-sm text-destructive">Couldn’t load this account’s spending summary.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
          Retry
        </Button>
      </Section>
    );
  }
  if (!data) {
    return (
      <Section title="Spending" action={toggle}>
        <p className="text-sm text-muted-foreground">Loading…</p>
      </Section>
    );
  }
  const totalUsd = data.categories.reduce((sum, c) => sum + c.spentUsd, 0);
  return (
    <Section
      title="Spending"
      description={`What this account was charged, last ${data.sinceDays} days — the same picture the user sees.`}
      action={toggle}
    >
      {totalUsd === 0 ? (
        <p className="text-sm text-muted-foreground">No categorized spending in this period.</p>
      ) : (
        <>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums">{usd(totalUsd)}</span>
            <span className="text-sm text-muted-foreground">spent</span>
          </div>
          <LineChart points={fillDays(data.daily, data.sinceDays)} fmt={fmtUsd} height={120} />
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

const ATTEMPT_LABEL: Record<"pending" | "failed" | "expired", string> = {
  pending: "Pending",
  failed: "Failed",
  expired: "Expired",
};

// ponytail: most-recent 50 payments, no pager — the paginated full record is
// the Transactions list below; add paging here if an account outgrows it.
const PAYMENTS_LIMIT = 50;

/** The selected account's money-in record — the admin twin of the user
 *  payments page: non-debit rows with receipt links + the attempts strip. */
function AdminPayments({ userRef }: { userRef: string }) {
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const { data, error, mutate } = useApiQuery(
    `${adminUserPaymentsApi(userRef)}?limit=${PAYMENTS_LIMIT}`,
    PaymentsResponseSchema,
    { revalidateOnFocus: false }
  );
  // Rule 13: a failed load is its own state, never "no payments".
  if (error) {
    return (
      <Section title="Payments">
        <p className="text-sm text-destructive">Couldn’t load this account’s payment history.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
          Retry
        </Button>
      </Section>
    );
  }
  if (!data) {
    return (
      <Section title="Payments">
        <p className="text-sm text-muted-foreground">Loading…</p>
      </Section>
    );
  }
  return (
    <Section
      title="Payments"
      description={
        data.total > data.entries.length
          ? `Money in and corrections — most recent ${data.entries.length} of ${data.total}.`
          : "Money in and corrections. Click a row for details."
      }
    >
      {data.attempts.length > 0 ? (
        <div className="rounded-lg border p-4">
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
                    <span
                      className={`tabular-nums ${e.amountUsd >= 0 ? "text-success" : "text-foreground"}`}
                    >
                      {e.amountUsd >= 0 ? "+" : ""}
                      {usdFine(e.amountUsd)}
                    </span>
                    <span className="text-xs text-muted-foreground">{usd(e.balanceAfterUsd)}</span>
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
    </Section>
  );
}

export function AdminBilling({
  linkedUser,
}: {
  /** Deep-linked from payment-anomaly alerts (`adminUrl`): /admin/billing?user=<id>
   *  preselects that account so alert → investigation is one click. Resolved on
   *  the SERVER and handed down (§11.10), so its label is in the first paint. */
  linkedUser: AdminUserOption | null;
}) {
  const [selected, setSelected] = React.useState<AdminUserOption | null>(linkedUser);
  const userId = selected?.id ?? "";
  const [amount, setAmount] = React.useState<string>("");
  const [note, setNote] = React.useState<string>("");
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [expanded, setExpanded] = React.useState<string | null>(null);

  // SWR keys on the selected user, so switching swaps the detail automatically;
  // `mutate()` refreshes it after an adjustment.
  const { data: detail, error: detailError, mutate } = useApiQuery<Detail>(
    userId ? adminUserBillingApi(userId) : null,
    AdminUserBillingResponseSchema,
    { revalidateOnFocus: false },
  );

  // Clear any prior adjustment message when the selected user changes (done
  // during render — the alternative to a synchronous setState in an effect).
  const [prevUserId, setPrevUserId] = React.useState(userId);
  if (prevUserId !== userId) {
    setPrevUserId(userId);
    setMsg(null);
  }

  async function applyAdjustment() {
    setMsg(null);
    const value = Number(amount);
    if (!Number.isFinite(value) || value === 0) {
      setMsg({ kind: "err", text: "Enter a non-zero amount (negative to deduct)." });
      return;
    }
    setBusy(true);
    try {
      const data = await apiSend(
        "POST",
        // The account is the path now (§10 A1) — `userId` is no longer a body field.
        adminUserBillingApi(userId),
        { amountUsd: value, note: note || undefined },
        AdminAdjustResponseSchema,
      );
      if (!data.ok) {
        setMsg({ kind: "err", text: "Adjustment failed." });
      } else {
        setMsg({
          kind: "ok",
          text: `Applied ${usd(value)}. New balance ${usd(data.balanceUsd)}.`,
        });
        setAmount("");
        setNote("");
        await mutate();
      }
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof ApiError ? err.message : "Adjustment failed." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <Section title="User">
        <div className="space-y-2">
          <Label className="block">Account</Label>
          <UserCombobox value={selected} onChange={setSelected} />
          {selected ? (
            <p className="font-mono text-xs text-muted-foreground">{selected.id}</p>
          ) : null}
        </div>

        <div className="space-y-2 border-t pt-4">
          <div className="flex flex-wrap gap-8">
            <div>
              <div
                className="text-xs uppercase tracking-wide text-muted-foreground"
                title="Settled funds in the wallet: total credits minus total debits."
              >
                Balance
              </div>
              <div className="text-2xl font-semibold tabular-nums">
                {detail ? usd(detail.balanceUsd) : "—"}
              </div>
            </div>
            <div>
              <div
                className="text-xs uppercase tracking-wide text-muted-foreground"
                title="Balance minus credit held for in-flight turns. This is what a new turn can spend."
              >
                Available
              </div>
              <div className="text-2xl font-semibold tabular-nums">
                {detail ? usd(detail.availableUsd) : "—"}
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {detail && detail.balanceUsd !== detail.availableUsd ? (
              <>
                <strong>{usd(detail.balanceUsd - detail.availableUsd)}</strong> is
                reserved for in-flight turns. <strong>Available</strong> = balance
                minus that hold; it’s released when the turn finishes.
              </>
            ) : (
              <>
                <strong>Balance</strong> is the settled wallet total.{" "}
                <strong>Available</strong> = balance minus any credit held for
                in-flight turns (they match when nothing is mid-generation).
              </>
            )}
          </p>
        </div>
      </Section>

      <Section
        title="Comp / correct credit"
        description="Positive grants credit; negative deducts (e.g. a manual chargeback correction). Recorded as an immutable ledger adjustment."
      >
        <div className="flex flex-wrap gap-2">
          {QUICK.map((q) => (
            <Button
              key={q}
              type="button"
              size="sm"
              variant={Number(amount) === q ? "default" : "outline"}
              onClick={() => setAmount(String(q))}
            >
              +{usd(q)}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="adj-amount">Amount (USD)</Label>
            <Input
              id="adj-amount"
              type="number"
              step="0.01"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-32"
            />
          </div>
          <div className="min-w-[16rem] flex-1 space-y-1.5">
            <Label htmlFor="adj-note">Note</Label>
            <Input
              id="adj-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="reason (optional)"
            />
          </div>
          <Button type="button" onClick={applyAdjustment} disabled={busy}>
            {busy ? "Applying…" : "Apply"}
          </Button>
        </div>
        {msg ? (
          <p className={`text-sm ${msg.kind === "err" ? "text-destructive" : "text-success"}`}>
            {msg.text}
          </p>
        ) : null}
      </Section>

      {userId ? (
        <Section
          title="Character unlocks"
          description="Paid characters this user unlocked. Refunding returns the price paid to their Char balance and revokes the unlock."
        >
          <AdminUnlocks key={userId} userRef={userId} onRefunded={() => void mutate()} />
        </Section>
      ) : null}

      {detail ? (
        <Section title="Lifetime activity">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Total added" value={usd(detail.stats.addedUsd)} tone="pos" />
            <Stat label="Total spent" value={usd(detail.stats.spentUsd)} />
            <Stat label="Refunded / clawed back" value={usd(detail.stats.clawedBackUsd)} />
            <Stat
              label="Transactions"
              value={String(detail.stats.count)}
              sub={
                detail.stats.lastAt
                  ? `last ${new Date(detail.stats.lastAt).toLocaleDateString()}`
                  : undefined
              }
            />
          </div>
        </Section>
      ) : null}

      {userId ? <AdminSpend userRef={userId} /> : null}
      {userId ? <AdminPayments userRef={userId} /> : null}

      <Section
        title="Transactions"
        description="Click a row to see its details. Newest first."
      >
        {detailError ? (
          <div className="space-y-3">
            <p className="text-sm text-destructive">
              Couldn’t load this account’s ledger — not the same as “no transactions”.
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
              Retry
            </Button>
          </div>
        ) : !detail ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : detail.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">No transactions.</p>
        ) : (
          <ul className="divide-y text-sm">
            {detail.entries.map((e) => {
              const isOpen = expanded === e.id;
              const details = ledgerDetailRows(e);
              return (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => setExpanded(isOpen ? null : e.id)}
                    className="flex w-full items-center justify-between gap-4 py-2.5 text-left hover:opacity-80"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{ledgerEntryLabel(e)}</span>
                        {e.source ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                            {e.source}
                          </span>
                        ) : null}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {new Date(e.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={`tabular-nums ${
                          e.amountUsd >= 0 ? "text-success" : "text-foreground"
                        }`}
                      >
                        {e.amountUsd >= 0 ? "+" : ""}
                        {usdFine(e.amountUsd)}
                      </span>
                      <span
                        className={`text-muted-foreground transition-transform ${isOpen ? "rotate-90" : ""}`}
                      >
                        ›
                      </span>
                    </div>
                  </button>
                  {isOpen ? (
                    <dl className="mb-2 ml-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-muted/40 p-3 text-xs">
                      <dt className="text-muted-foreground">Exact amount</dt>
                      <dd className="tabular-nums">{usdFine(e.amountUsd)}</dd>
                      <dt className="text-muted-foreground">Balance after</dt>
                      <dd className="tabular-nums">{usd(e.balanceAfterUsd)}</dd>
                      <dt className="text-muted-foreground">When</dt>
                      <dd>{new Date(e.createdAt).toLocaleString()}</dd>
                      {details.map(([k, v]) => (
                        <React.Fragment key={k}>
                          <dt className="text-muted-foreground">{k}</dt>
                          <dd className="break-all font-mono">{v}</dd>
                        </React.Fragment>
                      ))}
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
                      <dt className="text-muted-foreground">Ledger id</dt>
                      <dd className="break-all font-mono">{e.id}</dd>
                    </dl>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {/* Instance-wide, not per-user: the ledger invariant is a property of the
          whole wallet system, so it doesn't move with the user picker above. */}
      <LedgerIntegrity />
    </div>
  );
}
