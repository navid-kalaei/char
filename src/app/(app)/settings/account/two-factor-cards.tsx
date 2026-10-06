"use client";

import * as React from "react";
import { authClient } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BackupCodesPanel,
  ErrorLine,
  PasswordField,
  TWO_FACTOR_SECTION,
} from "./two-factor-ui";

/**
 * The two cards the {@link TwoFactorSection} orchestrator switches between:
 *   • EnrollCard   — the user does NOT have 2FA yet (idle → scan → confirm).
 *   • EnrolledCard — the user HAS 2FA (regenerate backup codes / turn off).
 * Each owns its own form state; the orchestrator owns only which one to show.
 */

function parseSecret(totpURI: string): string | null {
  try {
    return new URL(totpURI).searchParams.get("secret");
  } catch {
    return null;
  }
}

// ── Enroll ───────────────────────────────────────────────────────────────────

export function EnrollCard({
  hasPassword,
  promptEnroll,
  onDone,
}: {
  hasPassword: boolean;
  promptEnroll: boolean;
  /** Called with the fresh backup codes once the user confirms their first code. */
  onDone: (backupCodes: string[]) => void;
}) {
  const [step, setStep] = React.useState<"idle" | "scan">("idle");
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = React.useState<string | null>(null);
  const [secret, setSecret] = React.useState<string | null>(null);
  const [pendingCodes, setPendingCodes] = React.useState<string[]>([]);
  const [confirmCode, setConfirmCode] = React.useState("");

  const passwordArg = hasPassword ? password : "";

  async function onEnable(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (hasPassword && !password) {
      setError("Enter your password to continue.");
      return;
    }
    setBusy(true);
    const res = await authClient.twoFactor.enable({ password: passwordArg });
    setBusy(false);
    if (res.error || !res.data) {
      setError(res.error?.message ?? "Couldn't start 2FA setup.");
      return;
    }
    const { totpURI, backupCodes } = res.data;
    setSecret(parseSecret(totpURI));
    setPendingCodes(backupCodes ?? []);
    try {
      // Load the QR generator only on enroll — keeps `qrcode` out of the
      // settings bundle for everyone who never opens this flow.
      const { default: QRCode } = await import("qrcode");
      setQrDataUrl(await QRCode.toDataURL(totpURI, { margin: 1, width: 200 }));
    } catch {
      setQrDataUrl(null); // fall back to the manual-entry secret
    }
    setPassword("");
    setStep("scan");
  }

  async function onConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!confirmCode.trim()) {
      setError("Enter the 6-digit code from your app.");
      return;
    }
    setBusy(true);
    const res = await authClient.twoFactor.verifyTotp({ code: confirmCode.trim() });
    setBusy(false);
    if (res.error) {
      setError(res.error.message ?? "That code didn't match. Try again.");
      return;
    }
    onDone(pendingCodes); // hand the codes up; the orchestrator swaps to EnrolledCard
  }

  if (step === "scan") {
    return (
      <section className={TWO_FACTOR_SECTION}>
        <header className="space-y-1">
          <h2 className="text-lg font-semibold">Set up your authenticator</h2>
          <p className="text-sm text-muted-foreground">
            Scan this QR code with an authenticator app (1Password, Google
            Authenticator, Authy…), then enter the 6-digit code it shows.
          </p>
        </header>

        {qrDataUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={qrDataUrl}
            alt="Two-factor QR code"
            className="rounded-lg border bg-white p-2"
            width={200}
            height={200}
          />
        ) : null}
        {secret ? (
          <p className="text-xs text-muted-foreground">
            Can’t scan? Enter this key manually:{" "}
            <span className="font-mono break-all text-foreground">{secret}</span>
          </p>
        ) : null}

        <BackupCodesPanel codes={pendingCodes} />

        <form onSubmit={onConfirm} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="twofa-confirm">Code from your app</Label>
            <Input
              id="twofa-confirm"
              name="one-time-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              spellCheck={false}
              enterKeyHint="done"
              autoFocus
              placeholder="123456"
              value={confirmCode}
              onChange={(e) => setConfirmCode(e.target.value)}
            />
          </div>
          <ErrorLine>{error}</ErrorLine>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? "Verifying…" : "Verify & turn on"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setStep("idle");
                setPendingCodes([]);
                setConfirmCode("");
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      </section>
    );
  }

  return (
    <section className={TWO_FACTOR_SECTION}>
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">
          Two-factor authentication
          <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">
            Recommended
          </span>
        </h2>
        <p className="text-sm text-muted-foreground">
          Add a second step at sign-in — a code from your authenticator app, with
          email codes and one-time backup codes as fallbacks. Strongly recommended
          to protect your account.
        </p>
      </header>

      {promptEnroll ? (
        <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-sm">
          Two-factor authentication is required for admin accounts. Set it up below
          to unlock admin actions like publishing characters, editing tags, and the
          admin dashboard.
        </div>
      ) : null}

      <form onSubmit={onEnable} className="space-y-3">
        {hasPassword ? <PasswordField value={password} onChange={setPassword} /> : null}
        <ErrorLine>{error}</ErrorLine>
        <Button type="submit" disabled={busy}>
          {busy ? "Starting…" : "Set up two-factor"}
        </Button>
      </form>
    </section>
  );
}

// ── Manage (already enrolled) ────────────────────────────────────────────────

export function EnrolledCard({
  hasPassword,
  freshCodes,
  onDisabled,
}: {
  hasPassword: boolean;
  /** Backup codes just generated this session (enroll), shown once. */
  freshCodes?: string[];
  onDisabled: () => void;
}) {
  const [codes, setCodes] = React.useState<string[]>(freshCodes ?? []);
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const passwordArg = hasPassword ? password : "";

  function requirePassword(): boolean {
    if (hasPassword && !password) {
      setError("Enter your password to continue.");
      return false;
    }
    return true;
  }

  async function onRegenerate(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!requirePassword()) return;
    setBusy(true);
    const res = await authClient.twoFactor.generateBackupCodes({ password: passwordArg });
    setBusy(false);
    if (res.error || !res.data) {
      setError(res.error?.message ?? "Couldn't regenerate codes.");
      return;
    }
    setCodes(res.data.backupCodes ?? []);
    setPassword("");
  }

  async function onDisable() {
    if (busy) return;
    setError(null);
    if (!requirePassword()) return;
    setBusy(true);
    const res = await authClient.twoFactor.disable({ password: passwordArg });
    setBusy(false);
    if (res.error) {
      setError(res.error.message ?? "Couldn't disable 2FA.");
      return;
    }
    onDisabled();
  }

  return (
    <section className={TWO_FACTOR_SECTION}>
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">
          Two-factor authentication
          <span className="ml-2 rounded-full bg-success/15 px-2 py-0.5 text-xs font-semibold text-success">
            On
          </span>
        </h2>
        <p className="text-sm text-muted-foreground">
          You’ll enter a code from your authenticator app (or email) when you sign in.
        </p>
      </header>

      <BackupCodesPanel codes={codes} />

      <form onSubmit={onRegenerate} className="space-y-3">
        {hasPassword ? <PasswordField value={password} onChange={setPassword} /> : null}
        <ErrorLine>{error}</ErrorLine>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="outline" disabled={busy}>
            {busy ? "Working…" : "Regenerate backup codes"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="border-destructive/50 text-destructive hover:bg-destructive/10"
            disabled={busy}
            onClick={onDisable}
          >
            Turn off 2FA
          </Button>
        </div>
      </form>
    </section>
  );
}
