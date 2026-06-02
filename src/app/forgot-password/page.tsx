"use client";

import { useState } from "react";
import { Mail } from "lucide-react";
import { requestPasswordReset } from "@/lib/auth/client";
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
  IconField,
  MutedLink,
  SuccessPanel,
} from "@/components/auth/auth-ui";

/**
 * Step 1 of reset: request a link. We deliberately show the SAME neutral
 * confirmation whether or not the address has an account, so this page can't be
 * used to enumerate which emails are registered.
 */
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await requestPasswordReset({ email, redirectTo: "/reset-password" });
    } catch {
      // Swallow — never reveal success/failure of the lookup to the client.
    } finally {
      setSent(true);
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <Card className="w-full shadow-xl shadow-black/5">
        <CardHeader className="text-center">
          <CardTitle className="text-2xl">
            {sent ? "Check your inbox" : "Reset your password"}
          </CardTitle>
          <CardDescription>
            {sent
              ? "Follow the link in the email to choose a new password."
              : "Enter your email and we'll send you a link to choose a new password."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {sent ? (
            <SuccessPanel
              title="Reset link on its way"
              footer={
                <p className="text-sm text-muted-foreground">
                  <MutedLink href="/login">Back to sign in</MutedLink>
                </p>
              }
            >
              If an account exists for{" "}
              <span className="font-medium text-foreground">{email}</span>, a
              password-reset link is on its way. The link expires in 1 hour.
            </SuccessPanel>
          ) : (
            <form onSubmit={onSubmit} className="space-y-4">
              <IconField
                id="email"
                label="Email"
                icon={Mail}
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? <ButtonSpinner label="Sending…" /> : "Send reset link"}
              </Button>
              <p className="text-center text-sm text-muted-foreground">
                <MutedLink href="/login">Back to sign in</MutedLink>
              </p>
            </form>
          )}
        </CardContent>
      </Card>
    </AuthShell>
  );
}
