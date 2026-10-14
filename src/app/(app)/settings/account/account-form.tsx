"use client";

import * as React from "react";
import { authClient, useSession } from "@/lib/auth/client";
import { apiGet, ApiError } from "@/lib/api-client";
import { ACCOUNT_SESSIONS_API } from "@/lib/api-urls";
import { AccountSessionsResponseSchema, type AccountSession } from "@/lib/validators";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import {
  REFUND_FLOOR_MICRO,
  REFUND_REQUESTED_HEADER,
  REFUND_WINDOW_DAYS,
  type RefundSplit,
} from "@/lib/billing/refund-policy";
import { assertNever } from "@/lib/utils";
import { TwoFactorSection } from "./two-factor-section";

/**
 * Self-serve account management. Every action goes through Better Auth's own
 * endpoints, which derive the user from the session cookie — the browser never
 * names a userId:
 *  - change password   → verifies the CURRENT password server-side
 *  - sessions          → list through our own `ACCOUNT_SESSIONS_API` (Better
 *                        Auth's list is fresh-gated and 403'd after a day,
 *                        VT-118); revoke through Better Auth, still fresh-gated
 *  - delete account    → type-to-confirm + password; the server hook retires
 *                        everything outside the auth DB (account-cleanup.ts).
 *                        The dialog states the wallet split FIRST (a user who
 *                        deletes with money on the table has been told) and a
 *                        ticked "refund me" rides to the hook as a header —
 *                        refunds are handled by a person (billing-open-gaps §B4)
 */

const DELETE_PHRASE = "delete my account";


function Section({
  title,
  description,
  children,
  destructive = false,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
  destructive?: boolean;
}) {
  return (
    <section
      className={`space-y-3 rounded-xl border bg-card p-6 ${destructive ? "border-destructive/50" : ""}`}
    >
      <header className="space-y-1">
        <h2 className={`text-lg font-semibold ${destructive ? "text-destructive" : ""}`}>
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </header>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

/** Money-standard two decimals — a balance line is never sub-cent. */
const usd = (micro: number) => `$${(micro / MICRO_PER_USD).toFixed(2)}`;

/** Why nothing is auto-refundable, in one sentence; null = no money line. */
function refundLimit(r: RefundSplit): string | null {
  switch (r.reason) {
    case "refundable":
    case "zero":
      return null;
    case "bonus_only":
      return "Bonus credit and comps aren’t refundable, so nothing is sent back.";
    case "below_floor":
      return `Refunds start at ${usd(REFUND_FLOOR_MICRO)} (the card network keeps its fee), so this one is too small to send back.`;
    case "outside_window":
      return `Your top-ups are older than ${REFUND_WINDOW_DAYS} days, which is past the card network’s refund window.`;
    case "crypto_only":
      return "Crypto top-ups are refunded by hand — reply to the deletion receipt and we’ll sort it out.";
    case "bonus_used":
      // No figure: bonusUsedMicro is capped at what's left, not the full spend.
      return "The bonus credit you’ve used covers what’s left, and a refund cancels the bonus, so nothing is sent back.";
    default:
      return assertNever(r.reason);
  }
}

/**
 * The money part of the delete dialog. A failed read is its OWN state: it says
 * so and never disables the delete (the server re-reads at deletion and the
 * receipt says how to ask). Zero balance renders nothing.
 */
function RefundNotice({
  refund,
  requested,
  onChange,
}: {
  refund: RefundSplit | null;
  requested: boolean;
  onChange: (v: boolean) => void;
}) {
  if (refund === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Couldn’t load your balance. Purchased credit can still be refunded — reply to the
        deletion receipt email.
      </p>
    );
  }
  if (refund.reason === "zero") return null;
  // Everything that isn't refundable purchased money (promo, comps, money
  // already sent back) reads as one figure — the user sees two numbers that add up.
  const split = `${usd(refund.availableMicro)} left — ${usd(refund.purchasedMicro)} purchased, ${usd(refund.availableMicro - refund.purchasedMicro)} bonus or comped.`;
  const limit = refundLimit(refund);
  return (
    <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
      <p className="text-foreground">{split}</p>
      {limit ? (
        <p className="text-muted-foreground">{limit}</p>
      ) : (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={requested}
            onChange={(e) => onChange(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-input bg-background accent-primary"
          />
          <span>
            Refund {usd(refund.refundableMicro)} to my original payment method. A person
            handles it; bonus credit isn’t included
            {refund.bonusUsedMicro > 0
              ? `, and the ${usd(refund.bonusUsedMicro)} of bonus you’ve used comes off, because a refund cancels the bonus.`
              : "."}
          </span>
        </label>
      )}
    </div>
  );
}

function fmtDate(value: string | Date): string {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
}

/** Short human label for a session's user agent. */
function describeAgent(ua?: string | null): string {
  if (!ua) return "Unknown device";
  if (/firefox/i.test(ua)) return "Firefox";
  if (/edg\//i.test(ua)) return "Edge";
  if (/chrome|chromium/i.test(ua)) return "Chrome";
  if (/safari/i.test(ua)) return "Safari";
  if (/curl|wget|node|python/i.test(ua)) return "API client";
  return ua.slice(0, 40);
}

export function AccountForm({
  email,
  hasPassword,
  promptEnroll2fa = false,
  refund,
}: {
  email: string;
  hasPassword: boolean;
  promptEnroll2fa?: boolean;
  /** The wallet split the delete dialog shows; null = couldn't be read (its
   *  own state, never "nothing to refund" — hygiene rule 13). */
  refund: RefundSplit | null;
}) {
  const { data: current } = useSession();
  const currentToken = current?.session?.token ?? null;

  // ----- change password -----
  const [currentPassword, setCurrentPassword] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [pwBusy, setPwBusy] = React.useState(false);
  const [pwError, setPwError] = React.useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = React.useState(false);

  async function onChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwError(null);
    setPwSuccess(false);
    if (newPassword.length < 8) {
      setPwError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError("New passwords don't match.");
      return;
    }
    setPwBusy(true);
    const res = await authClient.changePassword({
      currentPassword,
      newPassword,
      revokeOtherSessions: false,
    });
    setPwBusy(false);
    if (res.error) {
      setPwError(res.error.message ?? "Could not change password.");
      return;
    }
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPwSuccess(true);
  }

  // ----- active sessions -----
  const [sessions, setSessions] = React.useState<AccountSession[] | null>(null);
  const [sessionsError, setSessionsError] = React.useState<string | null>(null);
  const [revoking, setRevoking] = React.useState<string | null>(null);

  const loadSessions = React.useCallback(async () => {
    try {
      const res = await apiGet(ACCOUNT_SESSIONS_API, AccountSessionsResponseSchema);
      setSessionsError(null);
      setSessions(res.sessions);
    } catch (err) {
      setSessionsError(err instanceof ApiError ? err.message : "Could not load sessions.");
    }
  }, []);

  React.useEffect(() => {
    void (async () => {
      await loadSessions();
    })();
  }, [loadSessions]);

  async function onRevoke(token: string) {
    setRevoking(token);
    const res = await authClient.revokeSession({ token });
    setRevoking(null);
    if (res.error) {
      setSessionsError(res.error.message ?? "Could not revoke session.");
      return;
    }
    await loadSessions();
  }

  // ----- delete account -----
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deletePhrase, setDeletePhrase] = React.useState("");
  const [deletePassword, setDeletePassword] = React.useState("");
  const [deleteBusy, setDeleteBusy] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const refundable = refund?.reason === "refundable";
  // Default ON: the policy is refund-to-source unless the user opts out.
  const [refundRequested, setRefundRequested] = React.useState(refundable);

  function closeDelete() {
    if (deleteBusy) return;
    setDeleteOpen(false);
    setDeletePhrase("");
    setDeletePassword("");
    setDeleteError(null);
    setRefundRequested(refundable);
  }

  async function onDelete() {
    setDeleteError(null);
    if (deletePhrase.trim().toLowerCase() !== DELETE_PHRASE) {
      setDeleteError(`Type “${DELETE_PHRASE}” exactly to confirm.`);
      return;
    }
    if (!deletePassword) {
      setDeleteError("Enter your password to confirm.");
      return;
    }
    setDeleteBusy(true);
    // The choice rides as a header: Better Auth's body schema drops unknown
    // keys, and the afterDelete hook reads the request. Absent = not requested.
    const res = await authClient.deleteUser({
      password: deletePassword,
      ...(refundable && refundRequested
        ? { fetchOptions: { headers: { [REFUND_REQUESTED_HEADER]: "1" } } }
        : {}),
    });
    if (res.error) {
      setDeleteBusy(false);
      setDeleteError(res.error.message ?? "Could not delete account.");
      return;
    }
    // Account and session are gone — a full load to the public landing.
    window.location.href = "/";
  }

  return (
    <div className="space-y-6">
      <TwoFactorSection hasPassword={hasPassword} promptEnroll={promptEnroll2fa} />

      <Section
        title="Change password"
        description="Your current password is required. Other devices stay signed in."
      >
        <form onSubmit={onChangePassword} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="current-password">Current password</Label>
            <Input
              id="current-password"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-password">New password</Label>
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                minLength={8}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm-password">Confirm new password</Label>
              <Input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                enterKeyHint="done"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={8}
              />
            </div>
          </div>
          {pwError ? <p className="text-sm text-destructive">{pwError}</p> : null}
          {pwSuccess ? (
            <p className="text-sm text-success">Password changed.</p>
          ) : null}
          <Button type="submit" disabled={pwBusy}>
            {pwBusy ? "Changing…" : "Change password"}
          </Button>
        </form>
      </Section>

      <Section
        title="Active sessions"
        description="Everywhere you're currently signed in. Revoke any session you don't recognize."
      >
        {/* A failed list is its own state, never an endless "Loading…"
            (fragility rule 13); a failed REVOKE keeps the loaded list below. */}
        {sessionsError ? (
          <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm text-destructive">{sessionsError}</span>
            {sessions === null ? (
              <Button type="button" variant="outline" size="sm" onClick={() => void loadSessions()}>
                Retry
              </Button>
            ) : null}
          </div>
        ) : null}
        {sessions === null ? (
          sessionsError ? null : (
            <p className="text-sm text-muted-foreground">Loading sessions…</p>
          )
        ) : sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">No active sessions.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {sessions.map((s) => {
              const isCurrent = s.token === currentToken;
              return (
                <li key={s.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {describeAgent(s.userAgent)}
                      {isCurrent ? (
                        <span className="ml-2 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary">
                          This session
                        </span>
                      ) : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      Signed in {fmtDate(s.createdAt)}
                      {s.ipAddress ? ` · ${s.ipAddress}` : ""}
                    </p>
                  </div>
                  {isCurrent ? null : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={revoking === s.token}
                      onClick={() => onRevoke(s.token)}
                    >
                      {revoking === s.token ? "Revoking…" : "Revoke"}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section
        title="Delete account"
        description="Permanently deletes your account. You'll be signed out everywhere and lose access to every chat, persona, lorebook, and character — signing up again starts completely fresh. This cannot be undone."
        destructive
      >
        <Button type="button" variant="outline" className="border-destructive/50 text-destructive hover:bg-destructive/10" onClick={() => setDeleteOpen(true)}>
          Delete my account…
        </Button>
      </Section>

      <ConfirmDialog
        open={deleteOpen}
        title="Delete this account?"
        description={
          <>
            This permanently deletes <span className="font-medium text-foreground">{email}</span>.
            You lose access to everything in it, and registering again starts a brand-new
            account. There is no undo.
          </>
        }
        confirmLabel="Delete account"
        destructive
        busy={deleteBusy}
        onConfirm={onDelete}
        onCancel={closeDelete}
      >
        <div className="space-y-3">
          <RefundNotice refund={refund} requested={refundRequested} onChange={setRefundRequested} />
          <div className="space-y-1.5">
            <Label htmlFor="delete-phrase">
              Type <span className="font-mono font-semibold">{DELETE_PHRASE}</span> to confirm
            </Label>
            <Input
              id="delete-phrase"
              autoComplete="off"
              value={deletePhrase}
              onChange={(e) => setDeletePhrase(e.target.value)}
              placeholder={DELETE_PHRASE}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="delete-password">Your password</Label>
            <Input
              id="delete-password"
              type="password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
            />
          </div>
          {deleteError ? <p className="text-sm text-destructive">{deleteError}</p> : null}
        </div>
      </ConfirmDialog>
    </div>
  );
}
