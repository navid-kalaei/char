"use client";

import { useEffect, useEffectEvent, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { buildSearchParams, useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { StatusBadge } from "@/components/ui/status-badge";

// Mirror of the server's DEFAULT_PAGE_SIZE / DEFAULT_SORT: a URL with no ?size=
// /?sort=/?dir= means these, so we omit those params when the selection equals
// the default (keeps the default URL clean).
const DEFAULT_PAGE_SIZE = 25;
/** The sortable columns — the values the client sends in ?sort= (mirrors the
 *  server's SORT_SQL allowlist in page.tsx). */
export type AdminSortKey = "joined" | "name" | "chats" | "messages" | "tokens" | "active";
const DEFAULT_SORT: AdminSortKey = "joined";

/** A sortable column header. Hoisted to module scope (not nested in the table
 *  component) so it isn't a fresh component type on every render — the current
 *  sort/dir and the click handler come in as props. */
function SortHeader({
  label,
  col,
  align = "left",
  sort,
  dir,
  onSort,
}: {
  label: string;
  col: AdminSortKey;
  align?: "left" | "right";
  sort: AdminSortKey;
  dir: "asc" | "desc";
  onSort: (col: AdminSortKey) => void;
}) {
  const active = sort === col;
  return (
    <th className={`px-4 py-3 font-medium ${align === "right" ? "text-right" : "text-left"}`}>
      <button
        type="button"
        onClick={() => onSort(col)}
        className={`inline-flex items-center gap-1 hover:text-foreground ${
          active ? "text-foreground" : ""
        }`}
      >
        {label}
        <span className="text-[10px] leading-none">
          {active ? (dir === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </button>
    </th>
  );
}

export interface AdminUser {
  id: string;
  name: string | null;
  email: string;
  emailVerified: boolean;
  role: string | null;
  banned: boolean | null;
  banReason: string | null;
  banExpires: string | Date | null;
  birthdate: string | null;
  gender: string | null;
  createdAt: string | Date;
  lastSeenAt: string | Date | null;
  lastActiveAt: string | Date | null;
  ipAddress: string | null;
  userAgent: string | null;
  activeSessions: number;
  chatCount: number;
  messageCount: number;
  tokensSent: number;
  tokensReceived: number;
  online: boolean;
}

function fmtDate(iso: string | Date): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return String(iso);
  }
}

/** Coarse "x ago" for last-active; falls back to a date past a day. */
function fmtRelative(d: string | Date): string {
  const ms = Date.now() - new Date(d).getTime();
  if (ms < 60_000) return "just now";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return fmtDate(d);
}

/** Compact token count: 1234 → "1.2k", 1_200_000 → "1.2M". */
function fmtTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

// Same heuristic as the account page's session list — coarse browser family only.
function describeAgent(ua?: string | null): string {
  if (!ua) return "";
  if (/firefox/i.test(ua)) return "Firefox";
  if (/edg\//i.test(ua)) return "Edge";
  if (/chrome|chromium/i.test(ua)) return "Chrome";
  if (/safari/i.test(ua)) return "Safari";
  if (/curl|wget|node|python/i.test(ua)) return "API client";
  return "";
}

/**
 * Scannable users list with SERVER-SIDE search, filter, sort, and paging — all
 * driven through the URL (?q=&chats=&online=&sort=&dir=&page=&size=) so Postgres
 * does the work and the browser never holds more than one page. chatCount /
 * messageCount are real columns now, so sorting by them is a normal SQL sort.
 * Every row links to the per-user detail page.
 */
export function AdminUsersTable({
  users,
  currentAdminId,
  page,
  pageSize,
  pageSizes,
  total,
  query,
  hasChats,
  online,
  sort,
  dir,
}: {
  users: AdminUser[];
  currentAdminId: string;
  page: number;
  pageSize: number;
  pageSizes: number[];
  total: number;
  query: string;
  hasChats: boolean;
  online: boolean;
  sort: AdminSortKey;
  dir: "asc" | "desc";
}) {
  const router = useRouter();
  const [q, setQ] = useState(query);

  // Keep the input in sync if the URL changes from under us (back/forward).
  // Adjusted during render (the blessed alternative to a prop→state sync effect)
  // so it never triggers a synchronous setState in an effect.
  const [prevQuery, setPrevQuery] = useState(query);
  if (prevQuery !== query) {
    setPrevQuery(query);
    setQ(query);
  }

  function go(next: {
    q?: string;
    hasChats?: boolean;
    online?: boolean;
    page?: number;
    size?: number;
    sort?: AdminSortKey;
    dir?: "asc" | "desc";
  }) {
    const nq = (next.q ?? q).trim();
    const nHasChats = next.hasChats ?? hasChats;
    const nOnline = next.online ?? online;
    const nPage = next.page ?? page;
    const nSize = next.size ?? pageSize;
    const nSort = next.sort ?? sort;
    const nDir = next.dir ?? dir;
    // Omit any param equal to its default so the canonical /admin URL stays clean.
    const qs = buildSearchParams(
      [
        { key: "q" },
        { key: "chats", default: false, serialize: () => "1" },
        { key: "online", default: false, serialize: () => "1" },
        { key: "sort", default: DEFAULT_SORT },
        { key: "dir", default: "desc" },
        { key: "page", default: 1 },
        { key: "size", default: DEFAULT_PAGE_SIZE },
      ],
      {
        q: nq,
        chats: nHasChats,
        online: nOnline,
        sort: nSort,
        dir: nDir,
        page: nPage,
        size: nSize,
      },
    );
    router.push(qs ? `/admin?${qs}` : "/admin");
  }

  // Click a column: toggle direction if already sorted by it, else switch to it
  // (text columns default to ascending, counts/dates to descending).
  function onSort(col: AdminSortKey) {
    if (sort === col) {
      go({ dir: dir === "asc" ? "desc" : "asc", page: 1 });
    } else {
      go({ sort: col, dir: col === "name" ? "asc" : "desc", page: 1 });
    }
  }

  // Debounce text search → URL. On mount debouncedQ === query, so the guard
  // below no-ops (no initial push) — no first-render ref needed.
  const debouncedQ = useDebouncedValue(q, 350);
  // Reads the latest query/go (effect event) so it triggers only on the
  // debounced value, not on every URL change.
  const pushQuery = useEffectEvent((next: string) => {
    if (next.trim() !== query) go({ q: next, page: 1 });
  });
  useEffect(() => {
    pushQuery(debouncedQ);
  }, [debouncedQ]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by name, email, or id…"
          className="w-full max-w-xs rounded-md border bg-background px-3 py-1.5 text-base sm:text-sm"
        />
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={hasChats}
            onChange={(e) => go({ hasChats: e.target.checked, page: 1 })}
            className="h-4 w-4 rounded border"
          />
          Has chats
        </label>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={online}
            onChange={(e) => go({ online: e.target.checked, page: 1 })}
            className="h-4 w-4 rounded border"
          />
          Online now
        </label>
        <span className="ml-auto text-xs text-muted-foreground">
          {total === 0 ? "No matches" : `${from}–${to} of ${total}`}
        </span>
      </div>

      {/* Mobile (<lg): stacked cards — the 8-col table would force horizontal
          scroll on a phone. Desktop keeps the exact table below. */}
      <ul className="space-y-2 lg:hidden">
        {users.map((u) => {
          const href = `/admin/users/${encodeURIComponent(u.id)}`;
          const tokens = u.tokensSent + u.tokensReceived;
          return (
            <li key={u.id}>
              <Link
                href={href}
                className="block rounded-xl border p-4 hover:bg-muted/30"
              >
                <div className="flex items-center gap-2 font-medium">
                  <span
                    className={
                      u.online
                        ? "h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-500"
                        : "h-2 w-2 shrink-0 rounded-full bg-transparent"
                    }
                    aria-label={u.online ? "Online now" : undefined}
                  />
                  <span className="truncate">{u.name || u.email}</span>
                  {u.id === currentAdminId && (
                    <span className="text-xs font-normal text-muted-foreground">(you)</span>
                  )}
                  {u.role === "admin" && (
                    <StatusBadge variant="info" className="ml-auto shrink-0">
                      admin
                    </StatusBadge>
                  )}
                </div>
                {u.name && (
                  <div className="truncate pl-4 text-xs text-muted-foreground">{u.email}</div>
                )}
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Chats</dt>
                    <dd className="tabular-nums">{u.chatCount || "—"}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Messages</dt>
                    <dd className="tabular-nums">{u.messageCount || "—"}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Tokens</dt>
                    <dd className="tabular-nums">
                      {tokens > 0 ? `${fmtTokens(u.tokensSent)}/${fmtTokens(u.tokensReceived)}` : "—"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Status</dt>
                    <dd className={u.banned ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}>
                      {u.banned ? "Banned" : "Active"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Joined</dt>
                    <dd className="text-muted-foreground">{fmtDate(u.createdAt)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Last active</dt>
                    <dd className="text-muted-foreground">
                      {u.lastActiveAt
                        ? fmtRelative(u.lastActiveAt)
                        : u.lastSeenAt
                          ? fmtDate(u.lastSeenAt)
                          : "Never"}
                    </dd>
                  </div>
                </dl>
              </Link>
            </li>
          );
        })}
        {users.length === 0 && (
          <li className="rounded-xl border px-4 py-10 text-center text-sm text-muted-foreground">
            No users match.
          </li>
        )}
      </ul>

      <div className="hidden overflow-x-auto rounded-xl border lg:block">
        <table className="w-full min-w-[920px] text-sm">
          <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <SortHeader label="User" col="name" sort={sort} dir={dir} onSort={onSort} />
              <th className="px-4 py-3 font-medium">Role</th>
              <SortHeader label="Chats" col="chats" align="right" sort={sort} dir={dir} onSort={onSort} />
              <SortHeader label="Messages" col="messages" align="right" sort={sort} dir={dir} onSort={onSort} />
              <SortHeader label="Tokens (↑in ↓out)" col="tokens" align="right" sort={sort} dir={dir} onSort={onSort} />
              <th className="px-4 py-3 font-medium">Status</th>
              <SortHeader label="Joined" col="joined" sort={sort} dir={dir} onSort={onSort} />
              <SortHeader label="Last active" col="active" sort={sort} dir={dir} onSort={onSort} />
            </tr>
          </thead>
          <tbody className="divide-y">
            {users.map((u) => {
              const device = describeAgent(u.userAgent);
              const href = `/admin/users/${encodeURIComponent(u.id)}`;
              return (
                <tr
                  key={u.id}
                  onClick={() => router.push(href)}
                  className="cursor-pointer hover:bg-muted/30"
                >
                  <td className="px-4 py-3">
                    <Link
                      href={href}
                      onClick={(e) => e.stopPropagation()}
                      className="block hover:underline"
                    >
                      <div className="flex items-center gap-2 font-medium">
                        <span
                          className={
                            u.online
                              ? "h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-500"
                              : "h-2 w-2 shrink-0 rounded-full bg-transparent"
                          }
                          title={u.online ? "Online now" : undefined}
                          aria-label={u.online ? "Online now" : undefined}
                        />
                        <span className="truncate">{u.name || u.email}</span>
                        {u.id === currentAdminId && (
                          <span className="text-xs font-normal text-muted-foreground">(you)</span>
                        )}
                      </div>
                      {u.name && (
                        <div className="truncate pl-4 text-xs text-muted-foreground">{u.email}</div>
                      )}
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    {u.role === "admin" ? (
                      <StatusBadge variant="info">admin</StatusBadge>
                    ) : (
                      <span className="text-muted-foreground">user</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {u.chatCount > 0 ? (
                      <span className="font-medium">{u.chatCount}</span>
                    ) : (
                      <span className="text-muted-foreground/50">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {u.messageCount > 0 ? (
                      u.messageCount
                    ) : (
                      <span className="text-muted-foreground/50">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                    {u.tokensSent + u.tokensReceived > 0 ? (
                      <span title={`${u.tokensSent.toLocaleString()} sent · ${u.tokensReceived.toLocaleString()} received`}>
                        <span className="text-muted-foreground">↑</span>
                        {fmtTokens(u.tokensSent)}{" "}
                        <span className="text-muted-foreground">↓</span>
                        {fmtTokens(u.tokensReceived)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground/50">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {u.banned ? (
                      <span className="inline-flex items-center gap-1.5 text-destructive">
                        <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
                        Banned
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                        Active
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                    {fmtDate(u.createdAt)}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {u.lastActiveAt || u.lastSeenAt ? (
                      <>
                        <div>
                          {u.lastActiveAt
                            ? fmtRelative(u.lastActiveAt)
                            : u.lastSeenAt
                              ? fmtDate(u.lastSeenAt)
                              : null}
                        </div>
                        <div className="text-xs text-muted-foreground/70">
                          {[device, u.activeSessions > 0 ? `${u.activeSessions} active` : ""]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground/70">Never</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {users.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  No users match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Per page
          <select
            value={pageSize}
            onChange={(e) => go({ size: Number(e.target.value), page: 1 })}
            className="rounded-md border bg-background px-2 py-1 text-base sm:text-sm text-foreground"
          >
            {pageSizes.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        {totalPages > 1 && (
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => go({ page: page - 1 })}
              >
                ← Prev
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => go({ page: page + 1 })}
              >
                Next →
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
