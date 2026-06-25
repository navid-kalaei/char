"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface UserOption {
  id: string;
  email: string;
  name: string | null;
}
interface Entry {
  id: string;
  kind: string;
  amountUsd: number;
  balanceAfterUsd: number;
  source: string | null;
  createdAt: string;
  meta: Record<string, unknown> | null;
}
interface Stats {
  addedUsd: number;
  spentUsd: number;
  clawedBackUsd: number;
  count: number;
  lastAt: string | null;
}
interface Detail {
  balanceUsd: number;
  availableUsd: number;
  stats: Stats;
  entries: Entry[];
}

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

const KIND_LABEL: Record<string, string> = {
  credit: "Top-up",
  debit: "Inference",
  refund: "Refund",
  chargeback: "Chargeback",
  adjustment: "Adjustment",
};

/** Turn a ledger row's meta JSON into labelled detail lines. */
function detailRows(e: Entry): Array<[string, string]> {
  const m = e.meta ?? {};
  const out: Array<[string, string]> = [];
  const str = (v: unknown) => (v == null ? "" : String(v));
  if (m.kind === "summary") out.push(["Type", "Auto-summary"]);
  if (m.model) out.push(["Model", str(m.model)]);
  if (m.chatId) out.push(["Chat", str(m.chatId)]);
  if (m.note) out.push(["Note", str(m.note)]);
  if (m.sessionId) out.push(["Stripe session", str(m.sessionId)]);
  if (m.chargeId) out.push(["Stripe charge", str(m.chargeId)]);
  if (m.disputeId) out.push(["Stripe dispute", str(m.disputeId)]);
  if (m.needsReview) out.push(["Needs review", "yes"]);
  return out;
}

/** Type-to-filter user picker — a raw <select> is unusable past a handful of
 * accounts. Filters by email, name, or id; click to choose. */
function UserCombobox({
  users,
  value,
  onChange,
}: {
  users: UserOption[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const boxRef = React.useRef<HTMLDivElement>(null);
  const selected = users.find((u) => u.id === value) ?? null;

  React.useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onDocClick);
    return () => document.removeEventListener("pointerdown", onDocClick);
  }, []);

  const q = query.trim().toLowerCase();
  const matches = (
    q
      ? users.filter(
          (u) =>
            u.email.toLowerCase().includes(q) ||
            (u.name?.toLowerCase().includes(q) ?? false) ||
            u.id.toLowerCase().includes(q)
        )
      : users
  ).slice(0, 50);

  function choose(u: UserOption) {
    onChange(u.id);
    setQuery("");
    setOpen(false);
  }

  return (
    <div ref={boxRef} className="relative max-w-md">
      <Input
        value={open ? query : selected?.email ?? ""}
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
          } else if (e.key === "Enter" && matches[active]) {
            e.preventDefault();
            choose(matches[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
      />
      {open ? (
        <ul className="absolute z-50 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-card py-1 shadow-lg">
          {matches.length === 0 ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">No matching users.</li>
          ) : (
            matches.map((u, i) => (
              <li key={u.id}>
                <button
                  type="button"
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(u)}
                  className={`flex w-full flex-col items-start px-3 py-2 text-left text-sm ${
                    i === active ? "bg-accent" : ""
                  } ${u.id === value ? "font-medium" : ""}`}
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
      <div className={`text-xl font-semibold tabular-nums ${tone === "pos" ? "text-emerald-500" : ""}`}>
        {value}
      </div>
      {sub ? <div className="text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-xl border bg-card p-6">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">{title}</h2>
        {description ? (
          <p className="text-sm text-muted-foreground">{description}</p>
        ) : null}
      </header>
      {children}
    </section>
  );
}

export function AdminBilling({ users }: { users: UserOption[] }) {
  const [userId, setUserId] = React.useState<string>(users[0]?.id ?? "");
  const [detail, setDetail] = React.useState<Detail | null>(null);
  const [amount, setAmount] = React.useState<string>("");
  const [note, setNote] = React.useState<string>("");
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [expanded, setExpanded] = React.useState<string | null>(null);

  const selected = users.find((u) => u.id === userId) ?? null;

  const load = React.useCallback(async (id: string) => {
    if (!id) return;
    setDetail(null);
    const res = await fetch(`/api/admin/billing?userId=${encodeURIComponent(id)}`, {
      cache: "no-store",
    });
    if (res.ok) setDetail((await res.json()) as Detail);
  }, []);

  // Clear any prior adjustment message when the selected user changes (done
  // during render — the alternative to a synchronous setState in an effect).
  const [prevUserId, setPrevUserId] = React.useState(userId);
  if (prevUserId !== userId) {
    setPrevUserId(userId);
    setMsg(null);
  }
  // Load the selected user's billing detail. The fetch is kicked off inside an
  // async boundary so the load's state updates land after the effect commits.
  React.useEffect(() => {
    void (async () => {
      await load(userId);
    })();
  }, [userId, load]);

  async function applyAdjustment() {
    setMsg(null);
    const value = Number(amount);
    if (!Number.isFinite(value) || value === 0) {
      setMsg({ kind: "err", text: "Enter a non-zero amount (negative to deduct)." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/billing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, amountUsd: value, note: note || undefined }),
      });
      const data = (await res.json()) as { ok?: boolean; balanceUsd?: number; error?: string };
      if (!res.ok || !data.ok) {
        setMsg({ kind: "err", text: data.error ?? "Adjustment failed." });
      } else {
        setMsg({
          kind: "ok",
          text: `Applied ${usd(value)}. New balance ${usd(data.balanceUsd ?? 0)}.`,
        });
        setAmount("");
        setNote("");
        await load(userId);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <Section title="User">
        <div className="space-y-2">
          <Label className="block">Account</Label>
          <UserCombobox users={users} value={userId} onChange={setUserId} />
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
                minus that hold; it&apos;s released when the turn finishes.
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
          <p className={`text-sm ${msg.kind === "err" ? "text-destructive" : "text-emerald-500"}`}>
            {msg.text}
          </p>
        ) : null}
      </Section>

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

      <Section
        title="Transactions"
        description="Click a row to see its details. Newest first."
      >
        {!detail ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : detail.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">No transactions.</p>
        ) : (
          <ul className="divide-y text-sm">
            {detail.entries.map((e) => {
              const isOpen = expanded === e.id;
              const details = detailRows(e);
              return (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => setExpanded(isOpen ? null : e.id)}
                    className="flex w-full items-center justify-between gap-4 py-2.5 text-left hover:opacity-80"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{KIND_LABEL[e.kind] ?? e.kind}</span>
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
                          e.amountUsd >= 0 ? "text-emerald-500" : "text-foreground"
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
    </div>
  );
}
