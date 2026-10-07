"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { blurOnEnter, cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { getProvider } from "@/lib/connection/providers";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { buildSearchParams } from "@/lib/url-params";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import {
  EMPTY_USAGE_FILTERS,
  EMPTY_USAGE_URL_STATE,
  RANGE_PRESETS,
  parseUsageUrlState,
  usageApiQuery,
  usageUrlQuery,
  type UsageFilters,
  type UsageUrlState,
} from "@/components/usage/usage-filters";
import { USAGE_PAGE_SIZE, UsageResultSchema } from "@/lib/validators";
import type { AdminUserOption } from "@/app/(app)/admin/billing/page";

/** Why a cost wears "≈" — the table's hover `title`, the phone card's line and
 *  the touch footnote all say the same thing. */
const ROUGH_COST_NOTE = "Model not in price table — rough estimate";

export interface UsageTableProps {
  /** "admin" adds the User column + user filter; "user" shows character/chat labels. */
  mode: "user" | "admin";
  /** API endpoint to fetch from. */
  endpoint: string;
  /** Distinct providers present in the log (filter dropdown). */
  providers: string[];
  /** Distinct models present in the log (filter dropdown). */
  models: string[];
  /** chatId → title (user mode) — keyed by the internal UUID, because that is
   *  what `usage_event.chat_id` holds and this map only labels ROWS. */
  chatTitles?: Record<string, string>;
  /** The character/chat FILTER options (user mode). Keyed by the humane SHORT
   *  ref, because that is what the URL and the API take — deliberately a
   *  different id space from `chatTitles` above, which is why they are separate
   *  props with different shapes rather than one map that could be read with the
   *  wrong currency. Empty/omitted = render no control. */
  characterOptions?: { ref: string; name: string }[];
  chatOptions?: { ref: string; title: string }[];
  /** The admin user picker's options (admin mode: row label + user filter). */
  users?: AdminUserOption[];
  /** The filter state the SERVER read out of the page URL (§11.12). Absent =
   *  everything default; passing it is what makes a filtered view shareable. */
  initial?: UsageUrlState;
  /** The page path the filters are mirrored onto — `/settings/usage` or
   *  `/admin/usage`. Spelled by the caller so this component stays surface-agnostic. */
  basePath: string;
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

/** The usage-table filter bar's state as one object (was 7 separate useStates). */
function useUsageFilters(initial: UsageFilters) {
  const [filters, setFilters] = useState<UsageFilters>(initial);
  const setFilter = useCallback(
    <K extends keyof UsageFilters>(key: K, value: UsageFilters[K]) =>
      setFilters((f) => ({ ...f, [key]: value })),
    [],
  );
  const reset = useCallback(() => setFilters(EMPTY_USAGE_FILTERS), []);
  return { filters, setFilters, setFilter, reset };
}

export function UsageTable(props: UsageTableProps) {
  const { mode, endpoint, providers, models, chatTitles, users, basePath } = props;
  // Only the user-facing log filters by character/chat: `/admin/usage` is
  // cross-user, where a picker over one account's library would be meaningless.
  const characterOptions = mode === "user" ? (props.characterOptions ?? []) : [];
  const chatOptions = mode === "user" ? (props.chatOptions ?? []) : [];
  const initial = props.initial ?? EMPTY_USAGE_URL_STATE;

  const { filters, setFilters, setFilter, reset } = useUsageFilters(initial.filters);
  const { q, provider, model, user, character, chat, range, since, until } = filters;
  const [page, setPage] = useState(initial.page);

  // Chrome only opens the calendar from the tiny indicator icon; make the whole
  // field open it. showPicker() needs a user gesture and isn't universal, so
  // fall back to plain focus.
  const openPicker = (el: HTMLInputElement | null) => {
    if (!el) return;
    try {
      el.showPicker();
    } catch {
      el.focus();
    }
  };

  const userEmail = useMemo(() => {
    const m = new Map<string, string>();
    for (const u of users ?? []) m.set(u.id, u.email);
    return m;
  }, [users]);

  // Debounce the free-text box so we don't fire a request per keystroke.
  const debouncedQ = useDebouncedValue(q, 300);

  // Any filter change resets to page 1. Adjusted during render (the alternative to
  // a sync effect) so it never sets state synchronously inside one.
  const filterKey = `${debouncedQ}|${provider}|${model}|${user}|${character}|${chat}|${range}|${since}|${until}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    setPage(1);
  }

  // The request URL fully encodes the filter state; SWR keys on it, so it dedupes
  // concurrent requests and ignores out-of-order responses (replacing the manual
  // reqId guard). keepPreviousData keeps the prior page visible while the next loads.
  const queryUrl = useMemo(
    () =>
      `${endpoint}?${usageApiQuery({ ...filters, q: debouncedQ }, page, {
        mode,
        pageSize: USAGE_PAGE_SIZE,
      })}`,
    // `filters` is excluded on purpose: `q` is used only through its DEBOUNCED
    // copy, so depending on the object would refetch on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [endpoint, mode, debouncedQ, provider, model, user, character, chat, range, since, until, page],
  );

  // §11.12: mirror the live filters into the page URL so the view is
  // bookmarkable and shareable. `replaceState`, not the Next router: these are
  // client-fetched filters over a server page that would otherwise re-render in
  // full on every keystroke, and a history entry per keystroke would bury Back.
  const urlQuery = usageUrlQuery({ ...filters, q: debouncedQ }, page);
  useEffect(() => {
    const next = `${basePath}${urlQuery ? `?${urlQuery}` : ""}`;
    if (window.location.pathname + window.location.search !== next) {
      window.history.replaceState(null, "", next);
    }
  }, [basePath, urlQuery]);

  // Back/Forward (and any other URL change we did not write) re-derives the
  // filters from the URL — the only path that changes state without writing
  // history, which is what lets Back actually go back.
  useEffect(() => {
    function onPop() {
      const state = parseUsageUrlState(
        Object.fromEntries(new URLSearchParams(window.location.search)),
      );
      setFilters(state.filters);
      setPage(state.page);
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [setFilters]);

  const { data, error, isLoading, isValidating } = useApiQuery(queryUrl, UsageResultSchema, {
    keepPreviousData: true,
  });
  const loading = isLoading || isValidating;

  const totals = data?.totals;
  const rows = data?.rows ?? [];
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  // The row carries its own name: `usage_event.character_name` is denormalized
  // at write time (usage-log.ts), so there is no id→name map to keep in sync —
  // and no `?? id` fallback that can render a raw id when a join drifts.
  const charLabel = (r: { characterName: string | null }) => r.characterName ?? "—";
  const chatLabel = (id: string | null) => (id ? chatTitles?.[id] ?? null : null);

  return (
    <div className="space-y-4">
      {/* Summary cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border bg-card p-4 max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:py-3">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Requests</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums max-sm:mt-0">
            {totals ? numFmt.format(totals.requests) : "—"}
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4 max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:py-3">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Tokens</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums max-sm:mt-0">
            {totals ? numFmt.format(totals.tokens) : "—"}
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4 max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:py-3">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Est. cost</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums max-sm:mt-0">
            {totals ? fmtUsd(totals.costUsd) : "—"}
          </div>
        </div>
      </div>

      {/* Filters: one compact toolbar row (wraps gracefully on narrow screens). */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-44 flex-1 max-sm:basis-full">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setFilter("q", e.target.value)}
            placeholder="Search model, provider, character…"
            aria-label="Search usage"
            enterKeyHint="search"
            onKeyDown={blurOnEnter}
            autoComplete="off"
            spellCheck={false}
            className="pl-9 pr-8"
          />
          {q && (
            <button
              type="button"
              onClick={() => setFilter("q", "")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {mode === "admin" && users && users.length > 0 && (
          <Select
            value={user}
            onChange={(e) => setFilter("user", e.target.value)}
            aria-label="Filter by user"
            className="w-auto max-w-52 max-sm:max-w-none max-sm:min-w-[calc(50%-0.25rem)] max-sm:flex-1"
          >
            <option value="">All users</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.email}
              </option>
            ))}
          </Select>
        )}
        <Select
          value={provider}
          onChange={(e) => setFilter("provider", e.target.value)}
          aria-label="Filter by provider"
          className="w-auto max-w-44 max-sm:max-w-none max-sm:min-w-[calc(50%-0.25rem)] max-sm:flex-1"
        >
          <option value="">All providers</option>
          {providers.map((p) => (
            <option key={p} value={p}>
              {providerLabel(p)}
            </option>
          ))}
        </Select>
        <Select
          value={model}
          onChange={(e) => setFilter("model", e.target.value)}
          aria-label="Filter by model"
          className="w-auto max-w-52 max-sm:max-w-none max-sm:min-w-[calc(50%-0.25rem)] max-sm:flex-1"
        >
          <option value="">All models</option>
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </Select>
        {characterOptions.length > 0 && (
          <Select
            value={character}
            onChange={(e) => setFilter("character", e.target.value)}
            aria-label="Filter by character"
            className="w-auto max-w-52 max-sm:max-w-none max-sm:min-w-[calc(50%-0.25rem)] max-sm:flex-1"
          >
            <option value="">All characters</option>
            {characterOptions.map((c) => (
              <option key={c.ref} value={c.ref}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        {chatOptions.length > 0 && (
          <Select
            value={chat}
            onChange={(e) => setFilter("chat", e.target.value)}
            aria-label="Filter by chat"
            className="w-auto max-w-52 max-sm:max-w-none max-sm:min-w-[calc(50%-0.25rem)] max-sm:flex-1"
          >
            <option value="">All chats</option>
            {chatOptions.map((c) => (
              <option key={c.ref} value={c.ref}>
                {c.title}
              </option>
            ))}
          </Select>
        )}
        <div
          role="radiogroup"
          aria-label="Time range"
          className="inline-flex h-10 items-center gap-0.5 rounded-md border border-input bg-background p-1 max-sm:flex max-sm:w-full"
        >
          {RANGE_PRESETS.map((r) => (
            <button
              key={r.value}
              type="button"
              role="radio"
              aria-checked={range === r.value}
              onClick={() => setFilter("range", r.value)}
              className={cn(
                "rounded-sm px-2.5 py-1 text-xs font-medium transition-colors max-sm:h-full max-sm:flex-1",
                range === r.value
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
        {range === "custom" && (
          <div className="inline-flex items-center gap-1.5">
            <Input
              type="date"
              value={since}
              onChange={(e) => setFilter("since", e.target.value)}
              onClick={(e) => openPicker(e.currentTarget)}
              aria-label="From date"
              className="w-36 cursor-pointer scheme-dark"
            />
            <span className="text-muted-foreground">–</span>
            <Input
              type="date"
              value={until}
              onChange={(e) => setFilter("until", e.target.value)}
              onClick={(e) => openPicker(e.currentTarget)}
              aria-label="To date"
              className="w-36 cursor-pointer scheme-dark"
            />
          </div>
        )}
        {(q || provider || model || user || character || chat || range !== "all") && (
          <Button
            variant="ghost"
            size="sm"
            onClick={reset}
          >
            Reset
          </Button>
        )}
      </div>

      {error && (
        <p className="text-sm text-destructive" role="alert">
          Failed to load usage.
        </p>
      )}

      {/* Mobile (<lg): one card per event — the 8–9 col table side-scrolls on a
          phone otherwise. Desktop keeps the table below. */}
      <ul className="space-y-2 lg:hidden">
        {rows.map((r) => {
          const chat = chatLabel(r.chatId);
          return (
            <li key={r.id} className="rounded-xl border p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-medium">{charLabel(r)}</div>
                  {chat && <div className="truncate text-xs text-muted-foreground">{chat}</div>}
                </div>
                <span
                  className={
                    // Chat turns are the primary event; every rider/background
                    // kind (summary/extraction/task/screen) renders muted.
                    r.kind === "chat"
                      ? "shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-xs text-primary"
                      : "shrink-0 rounded-full border border-muted-foreground/20 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                  }
                >
                  {r.kind}
                </span>
              </div>
              <div className="mt-1 text-xs text-muted-foreground">{fmtDateTime(r.createdAt)}</div>
              {mode === "admin" && (
                <div className="text-xs text-muted-foreground">{userEmail.get(r.userId) ?? r.userId}</div>
              )}
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
                <div className="col-span-2 flex justify-between gap-2">
                  <dt className="text-muted-foreground">Model</dt>
                  <dd className="truncate text-right">{r.model}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">Total</dt>
                  <dd className="tabular-nums">{numFmt.format(r.totalTokens)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">Est. cost</dt>
                  <dd className="tabular-nums">
                    {fmtUsd(r.costUsd)}
                    {!r.priceKnown && <span className="ml-0.5 text-muted-foreground">≈</span>}
                  </dd>
                </div>
              </dl>
              {/* The card has no hover, so the "≈" says why in words. */}
              {!r.priceKnown && (
                <p className="mt-1.5 text-xs text-muted-foreground">≈ {ROUGH_COST_NOTE}</p>
              )}
            </li>
          );
        })}
      </ul>

      {/* Table */}
      {/* Six columns, not eight: prompt + completion ride under Total, so the
          table fits the settings column (max-w-3xl = 704px of content at every
          desktop width). At 720px min-width it scrolled inside its card and
          clipped Est. cost at desktop (VT-027). */}
      <div className="hidden overflow-x-auto rounded-xl border lg:block">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2.5 font-medium">When</th>
              {mode === "admin" && <th className="px-3 py-2.5 font-medium">User</th>}
              <th className="px-3 py-2.5 font-medium">Character</th>
              <th className="px-3 py-2.5 font-medium">Kind</th>
              <th className="px-3 py-2.5 font-medium">Model</th>
              <th className="px-3 py-2.5 text-right font-medium">
                Total
                <div className="whitespace-nowrap text-[10px] font-normal normal-case tracking-normal">prompt · completion</div>
              </th>
              <th className="whitespace-nowrap px-3 py-2.5 text-right font-medium">Est. cost</th>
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
                    <div className="font-medium">{charLabel(r)}</div>
                    {chat && (
                      <div className="text-xs text-muted-foreground">{chat}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={
                        r.kind === "chat"
                          ? "rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-xs text-primary"
                          : "rounded-full border border-muted-foreground/20 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                      }
                    >
                      {r.kind}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <div>{r.model}</div>
                    <div className="text-xs text-muted-foreground">{providerLabel(r.provider)}</div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                    <div className="font-medium">{numFmt.format(r.totalTokens)}</div>
                    <div className="text-xs text-muted-foreground">
                      {numFmt.format(r.promptTokens)} · {numFmt.format(r.completionTokens)}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums" title={r.priceKnown ? undefined : ROUGH_COST_NOTE}>
                    {fmtUsd(r.costUsd)}
                    {!r.priceKnown && <span className="ml-0.5 text-muted-foreground">≈</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {/* The cell's `title` never shows on a touch screen wide enough for the
            table (a tablet), so it gets the note once, inside the table's box
            (a sibling would pick up the parent's space-y margin on desktop). */}
        {rows.some((r) => !r.priceKnown) && (
          <p className="hidden border-t px-3 py-2 text-xs text-muted-foreground pointer-coarse:block">
            ≈ {ROUGH_COST_NOTE}
          </p>
        )}
      </div>

      {/* Empty / loading state. Rule 13: a failed load already shows its
          error above, so it must not ALSO read as "nothing recorded". */}
      {!loading && !error && rows.length === 0 && (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-sm text-muted-foreground">
          No usage recorded for these filters yet.
        </div>
      )}
      {loading && rows.length === 0 && (
        <div className="p-6 text-center text-sm text-muted-foreground">Loading…</div>
      )}

      {/* Pagination */}
      {data && data.total > data.limit && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            Page {Math.floor(data.offset / data.limit) + 1} of {totalPages} · {numFmt.format(data.total)} events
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
