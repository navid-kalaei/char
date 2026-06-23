"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

export interface ActionUser {
  id: string;
  email: string;
  name: string | null;
  banned: boolean;
  activeSessions: number;
}

/**
 * All account actions for one user, lifted out of the users table into the
 * detail page header. Ban/revoke confirm via dialog; unban is one click;
 * export streams the chats JSON via fetch→blob so the cookie rides along and
 * errors surface inline.
 */
export function AdminUserActions({ user, isSelf }: { user: ActionUser; isSelf: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banOpen, setBanOpen] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [banReason, setBanReason] = useState("");
  const [banDays, setBanDays] = useState("");

  async function post(payload: Record<string, unknown>, fallback: string) {
    setError(null);
    setBusy(true);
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
      setBusy(false);
    }
  }

  async function exportChats() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/chats/export?user=${encodeURIComponent(user.id)}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error ?? "Failed to export chats");
        return;
      }
      const blob = await res.blob();
      const name =
        res.headers.get("Content-Disposition")?.match(/filename="?([^"]+)"?/)?.[1] ??
        `char-chats-${user.id}.json`;
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
    } catch {
      setError("Network error");
    } finally {
      setBusy(false);
    }
  }

  async function confirmBan() {
    const days = banDays.trim() === "" ? undefined : Number(banDays);
    if (days != null && (!Number.isFinite(days) || days <= 0)) {
      setError("Expiry must be a positive number of days (or blank for permanent).");
      return;
    }
    const ok = await post(
      { action: "ban", reason: banReason.trim() || undefined, expiresInDays: days },
      "Failed to ban user"
    );
    if (ok) {
      setBanOpen(false);
      setBanReason("");
      setBanDays("");
    }
  }

  async function confirmRevoke() {
    if (await post({ action: "revoke" }, "Failed to revoke sessions")) setRevokeOpen(false);
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void exportChats()}>
          {busy ? "…" : "Export chats"}
        </Button>
        {isSelf ? (
          <span className="text-xs text-muted-foreground">This is you</span>
        ) : user.banned ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void post({ action: "unban" }, "Failed to unban user")}
          >
            {busy ? "…" : "Unban"}
          </Button>
        ) : (
          <>
            {user.activeSessions > 0 && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setRevokeOpen(true)}
                title="Force-logout without banning"
              >
                Revoke sessions
              </Button>
            )}
            <Button
              size="sm"
              className="bg-red-600 text-white hover:bg-red-700"
              disabled={busy}
              onClick={() => setBanOpen(true)}
            >
              Ban
            </Button>
          </>
        )}
      </div>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <ConfirmDialog
        open={banOpen}
        title={`Ban ${user.name || user.email}?`}
        destructive
        busy={busy}
        confirmLabel="Ban user"
        onCancel={() => {
          if (busy) return;
          setBanOpen(false);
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
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={revokeOpen}
        title={`Revoke sessions for ${user.name || user.email}?`}
        destructive
        busy={busy}
        confirmLabel="Revoke sessions"
        onCancel={() => {
          if (busy) return;
          setRevokeOpen(false);
          setError(null);
        }}
        onConfirm={() => void confirmRevoke()}
        description="Signs the user out of all devices immediately. They can sign back in — this does not ban them."
      />
    </div>
  );
}
