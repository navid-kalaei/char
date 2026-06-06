"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export interface AdminUser {
  id: string;
  name: string | null;
  email: string;
  emailVerified: boolean;
  role: string | null;
  banned: boolean | null;
  createdAt: string | Date;
  lastSeenAt: string | Date | null;
  ipAddress: string | null;
  userAgent: string | null;
  activeSessions: number;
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

// Node hands us fully-expanded IPv6 ("0000:0000:…:0001"); compress the longest
// zero run to "::" so loopback reads as "::1" instead of eight zero groups.
function fmtIp(ip: string): string {
  if (!ip.includes(":")) return ip;
  const compact = ip
    .split(":")
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")
    .replace(/(^|:)0(:0)+(:|$)/, "::");
  return compact === "::" ? ":: (localhost)" : compact;
}

// Same heuristic as the account page's session list — coarse browser family only.
function describeAgent(ua?: string | null): string {
  if (!ua) return "Unknown device";
  if (/firefox/i.test(ua)) return "Firefox";
  if (/edg\//i.test(ua)) return "Edge";
  if (/chrome|chromium/i.test(ua)) return "Chrome";
  if (/safari/i.test(ua)) return "Safari";
  if (/curl|wget|node|python/i.test(ua)) return "API client";
  return ua.slice(0, 40);
}

export function AdminUsersTable({
  users,
  currentAdminId,
}: {
  users: AdminUser[];
  currentAdminId: string;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggle(user: AdminUser) {
    setError(null);
    setBusyId(user.id);
    const action = user.banned ? "enable" : "disable";
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, userId: user.id }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error ?? `Failed to ${action} user`);
        return;
      }
      router.refresh();
    } catch {
      setError("Network error");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-3">
      {error && (
        <p className="text-sm text-destructive" role="alert">{error}</p>
      )}
      {/* overflow-x-auto (not hidden): six columns don't fit a phone, so the
          table scrolls sideways inside its card instead of being clipped. */}
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-medium">User</th>
              <th className="px-4 py-3 font-medium">Role</th>
              <th className="px-4 py-3 font-medium">Joined</th>
              <th className="px-4 py-3 font-medium">Last seen</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {users.map((u) => {
              const isSelf = u.id === currentAdminId;
              return (
                <tr key={u.id} className="hover:bg-muted/20">
                  <td className="px-4 py-3">
                    <div className="font-medium">{u.name || "—"}</div>
                    <div className="text-xs text-muted-foreground">
                      {u.email}
                      {u.emailVerified ? (
                        <span
                          className="ml-1.5 text-emerald-500"
                          title="Email verified"
                        >
                          ✓
                        </span>
                      ) : (
                        <span className="ml-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-px text-[10px] font-medium text-amber-600 dark:text-amber-400">
                          unverified
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {u.role === "admin" ? (
                      <span className="rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                        admin
                      </span>
                    ) : (
                      <span className="text-muted-foreground">user</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{fmtDate(u.createdAt)}</td>
                  <td className="px-4 py-3">
                    {u.lastSeenAt ? (
                      <>
                        <div className="text-muted-foreground">{fmtDate(u.lastSeenAt)}</div>
                        <div className="text-xs text-muted-foreground/70">
                          {[u.ipAddress && fmtIp(u.ipAddress), describeAgent(u.userAgent)]
                            .filter(Boolean)
                            .join(" · ")}
                          {u.activeSessions > 0
                            ? ` · ${u.activeSessions} active session${u.activeSessions === 1 ? "" : "s"}`
                            : ""}
                        </div>
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground/70">Never signed in</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {u.banned ? (
                      <span className="text-destructive">Disabled</span>
                    ) : (
                      <span className="text-emerald-500">Active</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {isSelf ? (
                      <span className="text-xs text-muted-foreground">(you)</span>
                    ) : (
                      <Button
                        size="sm"
                        variant={u.banned ? "outline" : "default"}
                        className={u.banned ? "" : "bg-red-600 text-white hover:bg-red-700"}
                        disabled={busyId === u.id}
                        onClick={() => toggle(u)}
                      >
                        {busyId === u.id ? "…" : u.banned ? "Enable" : "Disable"}
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
