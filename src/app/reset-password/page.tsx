"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, Lock, ShieldAlert } from "lucide-react";
import { resetPassword } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  AuthShell,
  ButtonSpinner,
  ErrorBanner,
  MutedLink,
  PasswordField,
} from "@/components/auth/auth-ui";

/**
 * Step 2 of reset: set a new password. Better Auth redirects the email link
 * here with ?token=… on success, or ?error=… if the token is missing/expired.
 */
function ResetPasswordForm() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get("token");
  const linkError = params.get("error");

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const invalidLink = !token || Boolean(linkError);
  const matches = confirm.length > 0 && password === confirm;
  const mismatch = confirm.length > 0 && password !== confirm;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError("Passwords don't match.");
      return;
    }
    if (!token) {
      setError("This reset link is invalid or has expired.");
      return;
    }
    setBusy(true);
    try {
      const res = await resetPassword({ newPassword: password, token });
      if (res.error) {
        setError(res.error.message ?? "This reset link is invalid or has expired.");
        return;
      }
      router.push("/login");
      router.refresh();
    } catch {
      setError("Could not reach the server. Is it running?");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="w-full shadow-xl shadow-black/5">
      <CardHeader className="text-center">
        <CardTitle className="text-2xl">
          {invalidLink ? "Link expired" : "Choose a new password"}
        </CardTitle>
        <CardDescription>
          {invalidLink
            ? "This reset link is invalid or has expired."
            : "Pick a strong password you don't use anywhere else."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {invalidLink ? (
          <div className="flex flex-col items-center space-y-5 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <ShieldAlert className="h-7 w-7" />
            </span>
            <p className="text-sm text-muted-foreground">
              Reset links expire after 1 hour for your security. Request a fresh
              one and we’ll email it right over.
            </p>
            <div className="w-full space-y-3">
              <Button className="w-full" onClick={() => router.push("/forgot-password")}>
                Request a new link
              </Button>
              <p className="text-sm text-muted-foreground">
                <MutedLink href="/login">Back to sign in</MutedLink>
              </p>
            </div>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            <PasswordField
              id="password"
              label="New password"
              icon={Lock}
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              autoComplete="new-password"
            />
            <div className="space-y-1.5">
              <PasswordField
                id="confirm"
                label="Confirm password"
                icon={Lock}
                required
                minLength={8}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Re-enter your password"
                autoComplete="new-password"
                enterKeyHint="go"
              />
              {matches && (
                <p className="flex items-center gap-1 text-xs font-medium text-primary">
                  <Check className="h-3.5 w-3.5" /> Passwords match
                </p>
              )}
              {mismatch && (
                <p className="text-xs text-muted-foreground">
                  Passwords don’t match yet.
                </p>
              )}
            </div>

            {error && <ErrorBanner>{error}</ErrorBanner>}

            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? <ButtonSpinner label="Saving…" /> : "Reset password"}
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              <MutedLink href="/login">Back to sign in</MutedLink>
            </p>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthShell>
      <Suspense fallback={null}>
        <ResetPasswordForm />
      </Suspense>
    </AuthShell>
  );
}
