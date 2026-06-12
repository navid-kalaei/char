"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Lock, Mail, MailCheck, User } from "lucide-react";
import { signIn, signUp, sendVerificationEmail } from "@/lib/auth/client";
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
  IconField,
  MutedLink,
  PasswordField,
} from "@/components/auth/auth-ui";
import { Turnstile, captchaEnabled } from "@/components/auth/turnstile";

// Mirror of the server REQUIRE_EMAIL_VERIFICATION flag, exposed to the browser
// so the form can show the "confirm your email" flow. Both default off.
const requireVerify = process.env.NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION === "1";

export function AuthForm({
  mode,
  next = "/",
  footer,
}: {
  mode: "login" | "signup";
  /** Where to land after a successful sign-in (sanitized, same-origin path). */
  next?: string;
  /** Rendered under the card, inside the centered column (e.g. the community
   *  attribution for /start share-link traffic). */
  footer?: React.ReactNode;
}) {
  const router = useRouter();
  const isSignup = mode === "signup";
  // Keep the return URL when toggling between sign in / create account.
  const suffix = next && next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  const toggleHref = `${isSignup ? "/login" : "/signup"}${suffix}`;
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set once a verification email has gone out (after signup, or after an
  // unverified login attempt) so we can show the "check your inbox" panel.
  const [needsVerify, setNeedsVerify] = useState(false);
  const [resent, setResent] = useState(false);
  // Turnstile token (null until solved). `captchaKey` remounts the widget to
  // mint a fresh token after a failed attempt — Turnstile tokens are single-use.
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);

  function resetCaptcha() {
    setCaptchaToken(null);
    setCaptchaKey((k) => k + 1);
  }

  async function resendVerification() {
    setBusy(true);
    setError(null);
    try {
      await sendVerificationEmail({ email, callbackURL: "/login" });
      setResent(true);
    } catch {
      // Stay neutral; the panel already tells them to check their inbox.
    } finally {
      setBusy(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (captchaEnabled && !captchaToken) {
      setError("Please complete the verification below.");
      return;
    }
    // Sent as the header the server-side captcha plugin checks. Empty when
    // captcha is disabled, which the server simply ignores.
    const fetchOptions = captchaToken
      ? { headers: { "x-captcha-response": captchaToken } }
      : undefined;

    setBusy(true);
    try {
      const res = isSignup
        ? await signUp.email({
            email,
            password,
            name: name.trim() || email,
            callbackURL: "/login",
            fetchOptions,
          })
        : await signIn.email({ email, password, callbackURL: "/login", fetchOptions });

      if (res.error) {
        // The just-used token is now spent — get a fresh one for the retry.
        resetCaptcha();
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

      // Land on the requested page (defaults to the library); refresh so server
      // components pick up the new session.
      router.push(next);
      router.refresh();
    } catch {
      resetCaptcha();
      setError("Could not reach the server. Is it running?");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <Card className="w-full shadow-xl shadow-black/5">
        <CardHeader className="text-center">
          <CardTitle className="text-2xl">
            {needsVerify
              ? "Check your inbox"
              : isSignup
                ? "Create your account"
                : "Welcome back"}
          </CardTitle>
          <CardDescription>
            {needsVerify
              ? "One more step before you can sign in."
              : isSignup
                ? "Your characters, chats, and keys stay private to you."
                : "Sign in to your private library."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {needsVerify ? (
            <div className="flex flex-col items-center space-y-5 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-primary/10 text-primary">
                <MailCheck className="h-7 w-7" />
              </span>
              <p className="text-sm text-muted-foreground">
                We sent a verification link to{" "}
                <span className="font-medium text-foreground">{email}</span>. Click
                it to activate your account — the link expires in 1 hour.
              </p>
              <div className="w-full space-y-3">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  disabled={busy || resent}
                  onClick={resendVerification}
                >
                  {busy ? (
                    <ButtonSpinner label="Sending…" />
                  ) : resent ? (
                    "Email sent ✓"
                  ) : (
                    "Resend verification email"
                  )}
                </Button>
                <p className="text-sm text-muted-foreground">
                  <MutedLink href="/login">Back to sign in</MutedLink>
                </p>
              </div>
            </div>
          ) : (
            <>
              <form onSubmit={onSubmit} className="space-y-4">
                {isSignup && (
                  <IconField
                    id="name"
                    label="Display name"
                    icon={User}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Optional"
                    autoComplete="name"
                  />
                )}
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
                <PasswordField
                  id="password"
                  label="Password"
                  icon={Lock}
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isSignup ? "At least 8 characters" : "••••••••"}
                  autoComplete={isSignup ? "new-password" : "current-password"}
                  hint={
                    !isSignup ? (
                      <Link
                        href="/forgot-password"
                        className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                      >
                        Forgot password?
                      </Link>
                    ) : undefined
                  }
                />

                <Turnstile key={captchaKey} onToken={setCaptchaToken} />

                {error && <ErrorBanner>{error}</ErrorBanner>}

                <Button
                  type="submit"
                  className="w-full"
                  disabled={busy || (captchaEnabled && !captchaToken)}
                >
                  {busy ? (
                    <ButtonSpinner label={isSignup ? "Creating account…" : "Signing in…"} />
                  ) : isSignup ? (
                    "Create account"
                  ) : (
                    "Sign in"
                  )}
                </Button>
              </form>

              <p className="mt-6 text-center text-sm text-muted-foreground">
                {isSignup ? (
                  <>
                    Already have an account? <MutedLink href={toggleHref}>Sign in</MutedLink>
                  </>
                ) : (
                  <>
                    New to loob? <MutedLink href={toggleHref}>Create an account</MutedLink>
                  </>
                )}
              </p>
            </>
          )}
        </CardContent>
      </Card>
      {footer}
    </AuthShell>
  );
}
