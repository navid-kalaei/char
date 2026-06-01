"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { signIn, signUp, sendVerificationEmail } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

// Mirror of the server REQUIRE_EMAIL_VERIFICATION flag, exposed to the browser
// so the form can show the "confirm your email" flow. Both default off.
const requireVerify = process.env.NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION === "1";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const isSignup = mode === "signup";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set once a verification email has gone out (after signup, or after an
  // unverified login attempt) so we can show the "check your inbox" panel.
  const [needsVerify, setNeedsVerify] = useState(false);

  async function resendVerification() {
    setBusy(true);
    setError(null);
    try {
      await sendVerificationEmail({ email, callbackURL: "/login" });
    } catch {
      // Stay neutral; the panel already tells them to check their inbox.
    } finally {
      setBusy(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = isSignup
        ? await signUp.email({
            email,
            password,
            name: name.trim() || email,
            callbackURL: "/login",
          })
        : await signIn.email({ email, password, callbackURL: "/login" });

      if (res.error) {
        // Unverified login: Better Auth has already re-sent a fresh link.
        if (res.error.code === "EMAIL_NOT_VERIFIED") {
          setNeedsVerify(true);
          return;
        }
        setError(res.error.message ?? "Something went wrong. Try again.");
        return;
      }

      // Signup with verification on: no session yet — wait for the email click.
      if (isSignup && requireVerify) {
        setNeedsVerify(true);
        return;
      }

      // Land on the library; refresh so server components pick up the session.
      router.push("/");
      router.refresh();
    } catch {
      setError("Could not reach the server. Is it running?");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container mx-auto flex min-h-screen max-w-md items-center justify-center py-10">
      <Card className="w-full">
        <CardHeader>
          <CardTitle>
            {needsVerify
              ? "Confirm your email"
              : isSignup
                ? "Create your account"
                : "Welcome back"}
          </CardTitle>
          <CardDescription>
            {needsVerify
              ? "One more step before you can sign in."
              : isSignup
                ? "Your characters, chats, and keys are private to your account."
                : "Sign in to your private library."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {needsVerify ? (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                We sent a verification link to{" "}
                <span className="font-medium">{email}</span>. Click it to activate
                your account — the link expires in 1 hour.
              </p>
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={busy}
                onClick={resendVerification}
              >
                {busy ? "…" : "Resend verification email"}
              </Button>
              <p className="text-center text-sm text-muted-foreground">
                <Link href="/login" className="underline underline-offset-4">
                  Back to sign in
                </Link>
              </p>
            </div>
          ) : (
          <>
          <form onSubmit={onSubmit} className="space-y-4">
            {isSignup && (
              <div className="space-y-1.5">
                <Label htmlFor="name">Display name</Label>
                <Input
                  id="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="optional"
                  autoComplete="name"
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={isSignup ? "new-password" : "current-password"}
              />
              {isSignup && (
                <p className="text-xs text-muted-foreground">At least 8 characters.</p>
              )}
              {!isSignup && (
                <p className="text-right text-xs">
                  <Link
                    href="/forgot-password"
                    className="text-muted-foreground underline underline-offset-4"
                  >
                    Forgot password?
                  </Link>
                </p>
              )}
            </div>

            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}

            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? "…" : isSignup ? "Create account" : "Sign in"}
            </Button>
          </form>

          <p className="mt-4 text-center text-sm text-muted-foreground">
            {isSignup ? (
              <>
                Already have an account?{" "}
                <Link href="/login" className="underline underline-offset-4">
                  Sign in
                </Link>
              </>
            ) : (
              <>
                No account yet?{" "}
                <Link href="/signup" className="underline underline-offset-4">
                  Create one
                </Link>
              </>
            )}
          </p>
          </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
