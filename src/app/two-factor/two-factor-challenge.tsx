"use client";

import * as React from "react";
import { KeyRound, Mail, ShieldCheck } from "lucide-react";
import { authClient } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import {
  ButtonSpinner,
  ErrorBanner,
  IconField,
  OrDivider,
} from "@/components/auth/auth-ui";

type Mode = "totp" | "otp" | "backup";

/**
 * The three second-factor paths, all backed by the Better Auth two-factor
 * plugin and sharing one code box:
 *   • totp   — 6-digit code from the user's authenticator app (the default).
 *   • otp    — emailed code (sendOtp → verifyOtp); the fallback if the device is
 *              lost or unavailable.
 *   • backup — one of the one-time recovery codes saved at enroll time.
 * "Trust this device for 30 days" is honored by Better Auth via a trusted-device
 * cookie, so a returning user on the same browser skips this screen.
 */
export function TwoFactorChallenge({ next }: { next: string }) {
  const [mode, setMode] = React.useState<Mode>("totp");
  const [code, setCode] = React.useState("");
  const [trustDevice, setTrustDevice] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [otpSent, setOtpSent] = React.useState(false);
  const [otpSending, setOtpSending] = React.useState(false);

  // Keep focus on the code field as the user mounts the page or switches method,
  // so the cursor is always where they're about to type (IconField wraps the
  // input and doesn't forward a ref, so target it by id).
  React.useEffect(() => {
    document.getElementById("two-factor-code")?.focus();
  }, [mode]);

  function switchMode(nextMode: Mode) {
    setMode(nextMode);
    setCode("");
    setError(null);
  }

  // Shared style for the text-link buttons (method switches + resend) so they
  // get a visible keyboard focus ring, not just the browser default.
  // Stacked fallback rows: 44px each on touch (they were 20px rows 8px apart).
  const linkBtn =
    "rounded-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11";

  // Better Auth answers "Invalid two factor cookie" when the sign-in step has
  // expired or /two-factor was opened cold. Say what the user can do about it.
  function describe(err: { code?: string; message?: string }, fallback: string) {
    return err.code === "INVALID_TWO_FACTOR_COOKIE"
      ? "This sign-in expired. Go back and sign in again."
      : (err.message ?? fallback);
  }

  async function sendEmailCode() {
    if (otpSending) return;
    setError(null);
    setOtpSending(true);
    const res = await authClient.twoFactor.sendOtp();
    setOtpSending(false);
    if (res.error) {
      setError(describe(res.error, "Couldn't send the code. Try again."));
      return;
    }
    setOtpSent(true);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return; // guard against Enter double-submit while a verify is in flight
    setError(null);
    const trimmed = code.trim();
    if (!trimmed) {
      setError("Enter your code.");
      return;
    }
    setBusy(true);
    const res =
      mode === "totp"
        ? await authClient.twoFactor.verifyTotp({ code: trimmed, trustDevice })
        : mode === "otp"
          ? await authClient.twoFactor.verifyOtp({ code: trimmed, trustDevice })
          : await authClient.twoFactor.verifyBackupCode({ code: trimmed });
    if (res.error) {
      setBusy(false);
      setError(describe(res.error, "That code didn't work. Try again."));
      return;
    }
    // Verified — the real session cookie is now set. Hard-navigate so the app
    // boots with a clean, fully-authenticated session.
    window.location.href = next;
  }

  const label =
    mode === "totp"
      ? "Authenticator code"
      : mode === "otp"
        ? "Emailed code"
        : "Backup code";
  const icon = mode === "backup" ? ShieldCheck : mode === "otp" ? Mail : KeyRound;

  return (
    <div className="space-y-5">
      <form onSubmit={onSubmit} className="space-y-4">
        <IconField
          id="two-factor-code"
          name="one-time-code"
          label={label}
          icon={icon}
          inputMode={mode === "backup" ? "text" : "numeric"}
          // OTP autofill only makes sense for the 6-digit codes; a backup code
          // (XXXXX-XXXXX) shouldn't trigger the browser's one-time-code suggestion.
          autoComplete={mode === "backup" ? "off" : "one-time-code"}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          enterKeyHint="go"
          placeholder={mode === "backup" ? "XXXXX-XXXXX" : "123456"}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />

        {mode === "otp" && !otpSent ? (
          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={otpSending}
            onClick={sendEmailCode}
          >
            {otpSending ? <ButtonSpinner label="Sending…" /> : "Email me a code"}
          </Button>
        ) : null}

        {mode === "otp" && otpSent ? (
          <p className="text-sm text-muted-foreground">
            We emailed you a code. It expires in a few minutes.{" "}
            <button
              type="button"
              onClick={sendEmailCode}
              disabled={otpSending}
              className={`${linkBtn} disabled:opacity-50`}
            >
              Resend
            </button>
          </p>
        ) : null}

        {mode !== "backup" ? (
          <label className="flex items-center gap-2 text-sm text-muted-foreground pointer-coarse:min-h-11">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-border"
              checked={trustDevice}
              onChange={(e) => setTrustDevice(e.target.checked)}
            />
            Trust this device for 30 days
          </label>
        ) : null}

        {error ? <ErrorBanner>{error}</ErrorBanner> : null}

        <Button
          type="submit"
          className="w-full"
          disabled={busy || (mode === "otp" && !otpSent)}
        >
          {busy ? <ButtonSpinner label="Verifying…" /> : "Verify"}
        </Button>
      </form>

      <OrDivider>Can’t use your app?</OrDivider>

      <div className="flex flex-col gap-2 text-center text-sm pointer-coarse:gap-0">
        {mode !== "totp" ? (
          <button
            type="button"
            onClick={() => switchMode("totp")}
            className={linkBtn}
          >
            Use your authenticator app
          </button>
        ) : null}
        {mode !== "otp" ? (
          <button
            type="button"
            onClick={() => switchMode("otp")}
            className={linkBtn}
          >
            Email me a code instead
          </button>
        ) : null}
        {mode !== "backup" ? (
          <button
            type="button"
            onClick={() => switchMode("backup")}
            className={linkBtn}
          >
            Use a backup code
          </button>
        ) : null}
      </div>
    </div>
  );
}
