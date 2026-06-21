"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";

interface UserOption {
  id: string;
  email: string;
  name: string | null;
  banned?: boolean;
}
interface Counts {
  negativeWalletCount: number;
  outstandingDebtUsd: number;
  chargebacks30dUsd: number;
  refunds30dUsd: number;
  chargebacks30dCount: number;
  refunds30dCount: number;
  unreviewedClawbacks: number;
}
interface NegWallet {
  userId: string;
  balanceUsd: number;
  chargebackCount: number;
  refundCount: number;
  lastClawbackAt: string | null;
}
interface Clawback {
  id: string;
  userId: string;
  kind: "refund" | "chargeback";
  amountUsd: number;
  source: string | null;
  refId: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
  reviewed: boolean;
  reviewedAt: string | null;
  reviewNote: string | null;
}
interface RiskData {
  counts: Counts;
  negativeWallets: NegWallet[];
  clawbacks: Clawback[];
}

function usd(n: number): string {
  const sign = n < 0 ? "−" : "";
  const abs = Math.abs(n);
  const digits = abs > 0 && abs < 0.01 ? 4 : 2;
  return `${sign}$${abs.toFixed(digits)}`;
}
function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return iso;
  }
}

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "bad" }) {
  return (
    <div className="rounded-lg border bg-background/40 p-4">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={`text-2xl font-semibold tabular-nums ${tone === "bad" ? "text-destructive" : ""}`}>{value}</div>
      {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

export function RiskReview({ users, currentAdminId }: { users: UserOption[]; currentAdminId: string }) {
  const emailFor = React.useMemo(() => new Map(users.map((u) => [u.id, u.email])), [users]);
  const [data, setData] = React.useState<RiskData | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [showReviewed, setShowReviewed] = React.useState(false);
  // Local ban state so a suspend/unsuspend reflects immediately without a full reload.
  const [bannedById, setBannedById] = React.useState<Record<string, boolean>>(
    () => Object.fromEntries(users.map((u) => [u.id, Boolean(u.banned)]))
  );
  // Local reviewed overrides for clawbacks just marked.
  const [reviewedIds, setReviewedIds] = React.useState<Set<string>>(new Set());

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/billing/risk");
      if (!res.ok) {
        setError(`Failed to load risk data (${res.status})`);
        return;
      }
      setData(await res.json());
    } catch {
      setError("Network error");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function toggleBan(userId: string) {
    const banned = bannedById[userId];
    setBusy(`ban:${userId}`);
    setError(null);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: banned ? "enable" : "disable", userId }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error ?? "Failed to update user");
        return;
      }
      setBannedById((m) => ({ ...m, [userId]: !banned }));
    } catch {
      setError("Network error");
    } finally {
      setBusy(null);
    }
  }

  async function markReviewed(c: Clawback) {
    if (!c.source || !c.refId) return;
    setBusy(`rev:${c.id}`);
    setError(null);
    try {
      const res = await fetch("/api/admin/billing/risk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: c.source, refId: c.refId }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error ?? "Failed to mark reviewed");
        return;
      }
      setReviewedIds((s) => new Set(s).add(c.id));
    } catch {
      setError("Network error");
    } finally {
      setBusy(null);
    }
  }

  const isReviewed = (c: Clawback) => c.reviewed || reviewedIds.has(c.id);

  return (
    <section className="rounded-xl border bg-card p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Risk &amp; chargebacks</h2>
          <p className="text-sm text-muted-foreground">
            Negative-balance users (debt from refunds/chargebacks on already-spent credit) and a
            refund/chargeback review queue. Suspending blocks access but does not erase the debt.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {error ? <p className="mb-3 text-sm text-destructive" role="alert">{error}</p> : null}
      {!data && loading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}

      {data ? (
        <>
          {/* Headline cards */}
          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Stat
              label="Outstanding debt"
              value={usd(data.counts.outstandingDebtUsd)}
              hint={`${data.counts.negativeWalletCount} negative wallet${data.counts.negativeWalletCount === 1 ? "" : "s"}`}
              tone={data.counts.outstandingDebtUsd > 0 ? "bad" : undefined}
            />
            <Stat label="Negative wallets" value={String(data.counts.negativeWalletCount)} />
            <Stat
              label="Chargebacks (30d)"
              value={usd(data.counts.chargebacks30dUsd)}
              hint={`${data.counts.chargebacks30dCount} event${data.counts.chargebacks30dCount === 1 ? "" : "s"}`}
              tone={data.counts.chargebacks30dCount > 0 ? "bad" : undefined}
            />
            <Stat
              label="Refunds (30d)"
              value={usd(data.counts.refunds30dUsd)}
              hint={`${data.counts.refunds30dCount} event${data.counts.refunds30dCount === 1 ? "" : "s"}`}
            />
            <Stat
              label="Unreviewed"
              value={String(data.counts.unreviewedClawbacks)}
              tone={data.counts.unreviewedClawbacks > 0 ? "bad" : undefined}
            />
          </div>

          {/* Negative-balance users */}
          <h3 className="mb-2 text-sm font-medium">Negative-balance users</h3>
          {data.negativeWallets.length === 0 ? (
            <p className="mb-6 text-sm text-muted-foreground">No users in debt. 🎉</p>
          ) : (
            <>
            <ul className="mb-6 space-y-2 lg:hidden">
              {data.negativeWallets.map((w) => {
                const isSelf = w.userId === currentAdminId;
                const banned = bannedById[w.userId];
                return (
                  <li key={w.userId} className="rounded-lg border p-4">
                    <div className="flex items-center gap-2">
                      <span className="break-all font-medium">{emailFor.get(w.userId) ?? w.userId}</span>
                      {banned ? (
                        <span className="rounded-full border border-destructive/30 bg-destructive/10 px-1.5 py-px text-[10px] font-medium text-destructive">
                          suspended
                        </span>
                      ) : null}
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Balance</dt>
                        <dd className="tabular-nums text-destructive">{usd(w.balanceUsd)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Chargebacks</dt>
                        <dd className="tabular-nums">{w.chargebackCount}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Refunds</dt>
                        <dd className="tabular-nums">{w.refundCount}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Last clawback</dt>
                        <dd className="text-muted-foreground">{fmtDate(w.lastClawbackAt)}</dd>
                      </div>
                    </dl>
                    {!isSelf && (
                      <Button
                        variant={banned ? "outline" : "default"}
                        size="sm"
                        className="mt-3 w-full"
                        disabled={busy === `ban:${w.userId}`}
                        onClick={() => void toggleBan(w.userId)}
                      >
                        {busy === `ban:${w.userId}` ? "…" : banned ? "Unsuspend" : "Suspend"}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>

            <div className="mb-6 hidden overflow-x-auto rounded-lg border lg:block">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">User</th>
                    <th className="px-4 py-2 text-right font-medium">Balance</th>
                    <th className="px-4 py-2 text-right font-medium">Chargebacks</th>
                    <th className="px-4 py-2 text-right font-medium">Refunds</th>
                    <th className="px-4 py-2 font-medium">Last clawback</th>
                    <th className="px-4 py-2 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {data.negativeWallets.map((w) => {
                    const isSelf = w.userId === currentAdminId;
                    const banned = bannedById[w.userId];
                    return (
                      <tr key={w.userId} className="hover:bg-muted/20">
                        <td className="px-4 py-2">
                          <span className="break-all">{emailFor.get(w.userId) ?? w.userId}</span>
                          {banned ? (
                            <span className="ml-2 rounded-full border border-destructive/30 bg-destructive/10 px-1.5 py-px text-[10px] font-medium text-destructive">
                              suspended
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums text-destructive">{usd(w.balanceUsd)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">
                          {w.chargebackCount}
                          {w.chargebackCount >= 2 ? (
                            <span className="ml-1.5 rounded-full border border-destructive/30 bg-destructive/10 px-1.5 py-px text-[10px] font-medium text-destructive">
                              repeat
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums">{w.refundCount}</td>
                        <td className="px-4 py-2 text-muted-foreground">{fmtDate(w.lastClawbackAt)}</td>
                        <td className="px-4 py-2 text-right">
                          {isSelf ? (
                            <span className="text-xs text-muted-foreground">(you)</span>
                          ) : (
                            <Button
                              variant={banned ? "outline" : "default"}
                              size="sm"
                              disabled={busy === `ban:${w.userId}`}
                              onClick={() => void toggleBan(w.userId)}
                            >
                              {busy === `ban:${w.userId}` ? "…" : banned ? "Unsuspend" : "Suspend"}
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}

          {/* Clawback review queue */}
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-medium">Refund / chargeback queue</h3>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={showReviewed} onChange={(e) => setShowReviewed(e.target.checked)} />
              Show reviewed
            </label>
          </div>
          {(() => {
            const rows = data.clawbacks.filter((c) => showReviewed || !isReviewed(c));
            if (rows.length === 0) {
              return <p className="text-sm text-muted-foreground">Nothing to review.</p>;
            }
            return (
              <>
              <ul className="space-y-2 lg:hidden">
                {rows.map((c) => {
                  const reviewed = isReviewed(c);
                  const chargeId =
                    (c.meta?.chargeId as string | undefined) ?? (c.meta?.disputeId as string | undefined) ?? "—";
                  return (
                    <li key={c.id} className={`rounded-lg border p-4 ${reviewed ? "opacity-50" : ""}`}>
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-xs ${
                            c.kind === "chargeback"
                              ? "bg-destructive/10 text-destructive"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {c.kind}
                        </span>
                        <span className="tabular-nums text-destructive">{usd(c.amountUsd)}</span>
                      </div>
                      <div className="mt-2 break-all text-sm">{emailFor.get(c.userId) ?? c.userId}</div>
                      <div className="text-xs text-muted-foreground">{fmtDate(c.createdAt)}</div>
                      <div className="break-all font-mono text-xs text-muted-foreground">{chargeId}</div>
                      {reviewed ? (
                        <div className="mt-3 text-xs text-emerald-500">reviewed ✓</div>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="mt-3 w-full"
                          disabled={busy === `rev:${c.id}` || !c.refId}
                          onClick={() => void markReviewed(c)}
                        >
                          {busy === `rev:${c.id}` ? "…" : "Mark reviewed"}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>

              <div className="hidden overflow-x-auto rounded-lg border lg:block">
                <table className="w-full min-w-[720px] text-sm">
                  <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 font-medium">Date</th>
                      <th className="px-4 py-2 font-medium">User</th>
                      <th className="px-4 py-2 font-medium">Type</th>
                      <th className="px-4 py-2 text-right font-medium">Amount</th>
                      <th className="px-4 py-2 font-medium">Charge</th>
                      <th className="px-4 py-2 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {rows.map((c) => {
                      const reviewed = isReviewed(c);
                      const chargeId =
                        (c.meta?.chargeId as string | undefined) ?? (c.meta?.disputeId as string | undefined) ?? "—";
                      return (
                        <tr key={c.id} className={`hover:bg-muted/20 ${reviewed ? "opacity-50" : ""}`}>
                          <td className="px-4 py-2 text-muted-foreground">{fmtDate(c.createdAt)}</td>
                          <td className="px-4 py-2 break-all">{emailFor.get(c.userId) ?? c.userId}</td>
                          <td className="px-4 py-2">
                            <span
                              className={`rounded px-1.5 py-0.5 text-xs ${
                                c.kind === "chargeback"
                                  ? "bg-destructive/10 text-destructive"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {c.kind}
                            </span>
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums text-destructive">{usd(c.amountUsd)}</td>
                          <td className="px-4 py-2 font-mono text-xs text-muted-foreground break-all">{chargeId}</td>
                          <td className="px-4 py-2 text-right">
                            {reviewed ? (
                              <span className="text-xs text-emerald-500">reviewed ✓</span>
                            ) : (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={busy === `rev:${c.id}` || !c.refId}
                                onClick={() => void markReviewed(c)}
                              >
                                {busy === `rev:${c.id}` ? "…" : "Mark reviewed"}
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              </>
            );
          })()}
        </>
      ) : null}
    </section>
  );
}
