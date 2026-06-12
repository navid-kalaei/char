"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { getProvider } from "@/lib/providers";

export interface UsageRow {
  id: string;
  userId: string;
  createdAt: string;
  kind: string;
  provider: string;
  model: string;
  chatId: string | null;
  characterId: string | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  tokenSource: string;
  costUsd: number;
  priceKnown: boolean;
}

interface UsageResult {
  totals: { requests: number; tokens: number; costUsd: number };
  rows: UsageRow[];
  page: number;
  pageSize: number;
  total: number;
}

export interface UsageTableProps {
  /** "admin" adds the User column + user filter; "user" shows character/chat labels. */
  mode: "user" | "admin";
  /** API endpoint to fetch from. */
  endpoint: string;
  /** Distinct providers present in the log (filter dropdown). */
  providers: string[];
  /** Distinct models present in the log (filter dropdown). */
  models: string[];
  /** characterId → display name (user mode). */
  characterNames?: Record<string, string>;
  /** chatId → title (user mode). */
  chatTitles?: Record<string, string>;
  /** userId → email (admin mode: row label + user filter). */
  users?: { id: string; email: string }[];
}

function fmtDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

const numFmt = new Intl.NumberFormat();

function fmtUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(n < 1 ? 3 : 2)}`;
}

function providerLabel(id: string): string {
  return getProvider(id)?.label ?? id;
}

export function UsageTable(props: UsageTableProps) {
  const { mode, endpoint, providers, models, characterNames, chatTitles, users } = props;

  const [q, setQ] = useState("");
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [user, setUser] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<UsageResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const userEmail = useMemo(() => {
    const m = new Map<string, string>();
    for (const u of users ?? []) m.set(u.id, u.email);
    return m;
  }, [users]);

  // Debounce the free-text box so we don't fire a request per keystroke.
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  // Any filter change resets to page 1.
  useEffect(() => {
    setPage(1);
  }, [debouncedQ, provider, model, user, from, to]);

  const reqId = useRef(0);
  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (debouncedQ) params.set("q", debouncedQ);
    if (provider) params.set("provider", provider);
    if (model) params.set("model", model);
    if (mode === "admin" && user) params.set("user", user);
    if (from) params.set("from", from);
    // `to` is exclusive; push it to end-of-day so the picked day is included.
    if (to) params.set("to", `${to}T23:59:59.999`);
    params.set("page", String(page));
    try {
      const res = await fetch(`${endpoint}?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        if (id === reqId.current) setError("Failed to load usage.");
        return;
      }
      const json = (await res.json()) as UsageResult;
      // Ignore out-of-order responses (a newer request already supersedes us).
      if (id === reqId.current) setData(json);
    } catch {
      if (id === reqId.current) setError("Network error.");
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [endpoint, mode, debouncedQ, provider, model, user, from, to, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = data?.totals;
  const rows = data?.rows ?? [];
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  const charLabel = (id: string | null) =>
    id ? characterNames?.[id] ?? id : "—";
  const chatLabel = (id: string | null) => (id ? chatTitles?.[id] ?? null : null);

  return (
    <div className="space-y-4">
      {/* Summary cards */}
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-xl border bg-card p-4">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Requests</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">
            {totals ? numFmt.format(totals.requests) : "—"}
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Tokens</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">
            {totals ? numFmt.format(totals.tokens) : "—"}
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Est. cost</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">
            {totals ? fmtUsd(totals.costUsd) : "—"}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[12rem] flex-1">
          <label className="mb-1 block text-xs text-muted-foreground">Search</label>
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="model, provider, character…"
          />
        </div>
        {mode === "admin" && users && users.length > 0 && (
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">User</label>
            <Select value={user} onChange={(e) => setUser(e.target.value)} className="w-44">
              <option value="">All users</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.email}
                </option>
              ))}
            </Select>
          </div>
        )}
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">Provider</label>
          <Select value={provider} onChange={(e) => setProvider(e.target.value)} className="w-40">
            <option value="">All</option>
            {providers.map((p) => (
              <option key={p} value={p}>
                {providerLabel(p)}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">Model</label>
          <Select value={model} onChange={(e) => setModel(e.target.value)} className="w-48">
            <option value="">All</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">From</label>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" />
        </div>
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">To</label>
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" />
        </div>
      </div>

      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2.5 font-medium">When</th>
              {mode === "admin" && <th className="px-3 py-2.5 font-medium">User</th>}
              <th className="px-3 py-2.5 font-medium">Character</th>
              <th className="px-3 py-2.5 font-medium">Kind</th>
              <th className="px-3 py-2.5 font-medium">Model</th>
              <th className="px-3 py-2.5 text-right font-medium">Prompt</th>
              <th className="px-3 py-2.5 text-right font-medium">Completion</th>
              <th className="px-3 py-2.5 text-right font-medium">Total</th>
              <th className="px-3 py-2.5 text-right font-medium">Est. cost</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((r) => {
              const chat = chatLabel(r.chatId);
              return (
                <tr key={r.id} className="hover:bg-muted/20">
                  <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">
                    {fmtDateTime(r.createdAt)}
                  </td>
                  {mode === "admin" && (
                    <td className="px-3 py-2.5">
                      <span className="text-xs text-muted-foreground">
                        {userEmail.get(r.userId) ?? r.userId}
                      </span>
                    </td>
                  )}
                  <td className="px-3 py-2.5">
                    <div className="font-medium">{charLabel(r.characterId)}</div>
                    {chat && (
                      <div className="text-xs text-muted-foreground">{chat}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={
                        r.kind === "summary"
                          ? "rounded-full border border-muted-foreground/20 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                          : "rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-xs text-primary"
                      }
                    >
                      {r.kind}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <div>{r.model}</div>
                    <div className="text-xs text-muted-foreground">{providerLabel(r.provider)}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                    {numFmt.format(r.promptTokens)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                    {numFmt.format(r.completionTokens)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums font-medium">
                    {numFmt.format(r.totalTokens)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums" title={r.priceKnown ? undefined : "Model not in price table — rough estimate"}>
                    {fmtUsd(r.costUsd)}
                    {!r.priceKnown && <span className="ml-0.5 text-muted-foreground">≈</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Empty / loading state */}
      {!loading && rows.length === 0 && (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
          No usage recorded for these filters yet.
        </div>
      )}
      {loading && rows.length === 0 && (
        <div className="p-6 text-center text-sm text-muted-foreground">Loading…</div>
      )}

      {/* Pagination */}
      {data && data.total > data.pageSize && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            Page {data.page} of {totalPages} · {numFmt.format(data.total)} events
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
