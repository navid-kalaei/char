"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ageFromBirthdate, genderLabel } from "@/lib/auth/demographics";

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
  // Open dialogs (null = closed). Ban and revoke both confirm; unban is one-click.
  const [banTarget, setBanTarget] = useState<AdminUser | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AdminUser | null>(null);
  const [banReason, setBanReason] = useState("");
  const [banDays, setBanDays] = useState("");

  // Single POST helper — every action returns { ok } or { error }.
  async function post(user: AdminUser, payload: Record<string, unknown>, fallback: string) {
    setError(null);
    setBusyId(user.id);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, ...payload }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error ?? fallback);
        return false;
      }
      router.refresh();
      return true;
    } catch {
      setError("Network error");
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function confirmBan() {
    if (!banTarget) return;
    const days = banDays.trim() === "" ? undefined : Number(banDays);
    if (days != null && (!Number.isFinite(days) || days <= 0)) {
      setError("Expiry must be a positive number of days (or blank for permanent).");
      return;
    }
    const ok = await post(
      banTarget,
      { action: "ban", reason: banReason.trim() || undefined, expiresInDays: days },
      "Failed to ban user"
    );
    if (ok) {
      setBanTarget(null);
      setBanReason("");
      setBanDays("");
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget) return;
    const ok = await post(revokeTarget, { action: "revoke" }, "Failed to revoke sessions");
    if (ok) setRevokeTarget(null);
  }

  function unban(user: AdminUser) {
    void post(user, { action: "unban" }, "Failed to unban user");
  }

  return (
    <div className="space-y-3">
      {error && (
        <p className="text-sm text-destructive" role="alert">{error}</p>
      )}
      {/* overflow-x-auto (not hidden): the columns don't fit a phone, so the
          table scrolls sideways inside its card instead of being clipped. */}
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-medium">User</th>
              <th className="px-4 py-3 font-medium">Role</th>
              <th className="px-4 py-3 font-medium">Age / Gender</th>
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
                  <td className="px-4 py-3">
                    {(() => {
                      const age = ageFromBirthdate(u.birthdate);
                      const g = genderLabel(u.gender);
                      if (age == null && !g) {
                        return <span className="text-xs text-muted-foreground/70">Not provided</span>;
                      }
                      return (
                        <>
                          <div className="text-muted-foreground">{age != null ? `${age} yrs` : "—"}</div>
                          <div className="text-xs text-muted-foreground/70">{g ?? "—"}</div>
                        </>
                      );
                    })()}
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
                      <>
                        <span className="text-destructive">Banned</span>
                        {u.banReason ? (
                          <div className="text-xs text-muted-foreground/70">{u.banReason}</div>
                        ) : null}
                        <div className="text-xs text-muted-foreground/70">
                          {u.banExpires ? `until ${fmtDate(u.banExpires)}` : "permanent"}
                        </div>
                      </>
                    ) : (
                      <span className="text-emerald-500">Active</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {isSelf ? (
                      <span className="text-xs text-muted-foreground">(you)</span>
                    ) : u.banned ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyId === u.id}
                        onClick={() => unban(u)}
                      >
                        {busyId === u.id ? "…" : "Unban"}
                      </Button>
                    ) : (
                      <div className="flex items-center justify-end gap-2">
                        {u.activeSessions > 0 ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busyId === u.id}
                            onClick={() => setRevokeTarget(u)}
                            title="Force-logout without banning"
                          >
                            Revoke sessions
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          className="bg-red-600 text-white hover:bg-red-700"
                          disabled={busyId === u.id}
                          onClick={() => setBanTarget(u)}
                        >
                          {busyId === u.id ? "…" : "Ban"}
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ConfirmDialog
        open={banTarget !== null}
        title={`Ban ${banTarget?.name || banTarget?.email || "user"}?`}
        destructive
        busy={busyId === banTarget?.id}
        confirmLabel="Ban user"
        onCancel={() => {
          if (busyId === banTarget?.id) return;
          setBanTarget(null);
          setBanReason("");
          setBanDays("");
          setError(null);
        }}
        onConfirm={() => void confirmBan()}
        description="Logs them out immediately, blocks future logins, and disables their SillyTavern account. Their data is retained."
      >
        <div className="space-y-3">
          <label className="block text-sm">
            <span className="mb-1 block text-foreground">Reason (optional)</span>
            <textarea
              value={banReason}
              onChange={(e) => setBanReason(e.target.value)}
              maxLength={500}
              rows={2}
              placeholder="e.g. payment fraud, ToS violation"
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-foreground">Expires in (days)</span>
            <input
              type="number"
              min={1}
              value={banDays}
              onChange={(e) => setBanDays(e.target.value)}
              placeholder="Blank = permanent"
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            />
          </label>
          {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={revokeTarget !== null}
        title={`Revoke sessions for ${revokeTarget?.name || revokeTarget?.email || "user"}?`}
        destructive
        busy={busyId === revokeTarget?.id}
        confirmLabel="Revoke sessions"
        onCancel={() => {
          if (busyId === revokeTarget?.id) return;
          setRevokeTarget(null);
          setError(null);
        }}
        onConfirm={() => void confirmRevoke()}
        description={
          <>
            Signs the user out of all devices immediately. They can sign back in — this does
            not ban them.
            {error ? <span className="mt-2 block text-destructive">{error}</span> : null}
          </>
        }
      />
    </div>
  );
}
