"use client";

import { useState } from "react";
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
  DiscordIcon,
  ErrorBanner,
  IconField,
  MutedLink,
  OrDivider,
  PasswordField,
} from "@/components/auth/auth-ui";
import { Turnstile, captchaEnabled } from "@/components/auth/turnstile";
import { truthyEnv } from "@/lib/env-flags";
import { SOCIAL_ERROR_MARKER, socialErrorMessage } from "@/lib/auth/auth-errors";

// Mirror of the server REQUIRE_EMAIL_VERIFICATION flag, exposed to the browser
// so the form can show the "confirm your email" flow. Both default off.
const requireVerify = truthyEnv(process.env.NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION);

// Mirror of the server's "Discord OAuth is configured" state. When off the
// button never renders, so an email-only instance is visually unchanged. Set
// NEXT_PUBLIC_DISCORD_AUTH_ENABLED=1 alongside the server DISCORD_CLIENT_ID/SECRET.
const discordAuthEnabled = truthyEnv(process.env.NEXT_PUBLIC_DISCORD_AUTH_ENABLED);

export function AuthForm({
  mode,
  next = "/",
  footer,
  intro,
  socialError,
}: {
  mode: "login" | "signup";
  /** Where to land after a successful sign-in (sanitized, same-origin path). */
  next?: string;
  /** Rendered under the card, inside the centered column (e.g. the community
   *  attribution for /start share-link traffic). */
  footer?: React.ReactNode;
  /** Replaces the card's default one-liner when `next` names a feature page
   *  (see `lib/auth/auth-intro.ts`): says what the sign-in is FOR. */
  intro?: string;
  /** Better Auth's error code when the page was reached via the Discord OAuth
   *  error redirect (`?social=discord&error=<CODE>`; see auth-errors.ts). */
  socialError?: string;
}) {
  const isSignup = mode === "signup";
  // Keep the return URL when toggling between sign in / create account.
  const suffix = next && next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  const toggleHref = `${isSignup ? "/login" : "/signup"}${suffix}`;
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(
    socialError === undefined ? null : socialErrorMessage(socialError)
  );
  const [busy, setBusy] = useState(false);
  // Separate from `busy` so the email form stays interactive while the Discord
  // redirect is being kicked off (and vice-versa).
  const [discordBusy, setDiscordBusy] = useState(false);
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

  // Kick off the Discord OAuth round-trip. signIn.social full-page-redirects to
  // Discord, so on success this never returns here — control resumes at `next`.
  // No captcha needed: the social endpoints aren't the ones the captcha guards.
  async function onDiscord() {
    setError(null);
    setDiscordBusy(true);
    try {
      // Build a same-page error return that preserves `next`, so a cancelled or
      // failed Discord flow drops the user back here with a friendly message.
      const errParams = new URLSearchParams();
      if (next && next !== "/") errParams.set("next", next);
      errParams.set(SOCIAL_ERROR_MARKER.key, SOCIAL_ERROR_MARKER.value);
      const here = isSignup ? "/signup" : "/login";

      const res = await signIn.social({
        provider: "discord",
        callbackURL: next,
        errorCallbackURL: `${here}?${errParams.toString()}`,
        // New Discord users land here too; keep them on the requested page.
        newUserCallbackURL: next,
      });
      if (res?.error) {
        setError(res.error.message ?? "Couldn't start Discord sign-in. Try again.");
        setDiscordBusy(false);
      }
      // Success path navigates away — leave the spinner up.
    } catch {
      setError("Could not reach Discord. Check your connection and try again.");
      setDiscordBusy(false);
    }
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

      // 2FA-enabled sign-in: password was correct but no session is issued yet.
      // Better Auth returns twoFactorRedirect; the two-factor client plugin's
      // onTwoFactorRedirect (lib/auth/client.ts) navigates to /two-factor. Bail
      // here so we don't race it with a push to a page that has no session.
      if (
        !isSignup &&
        (res.data as { twoFactorRedirect?: boolean } | undefined)?.twoFactorRedirect
      ) {
        return;
      }

      // Land on the requested page (defaults to Discover). A full load, like
      // the 2FA path: it drops the guest router cache along with the old session.
      window.location.assign(next);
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
              : (intro ??
                (isSignup
                  ? "Your characters, chats, and keys stay private to you."
                  : "Sign in to your private library."))}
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
              {discordAuthEnabled && (
                <div className="mb-1">
                  <Button
                    type="button"
                    onClick={onDiscord}
                    disabled={discordBusy || busy}
                    className="w-full gap-2.5 bg-discord-brand text-white shadow-xs shadow-discord-brand/30 transition-colors hover:bg-discord-brand-hover focus-visible:ring-discord-brand"
                  >
                    {discordBusy ? (
                      <ButtonSpinner label="Connecting to Discord…" />
                    ) : (
                      <>
                        <DiscordIcon className="h-[1.15rem] w-[1.15rem]" />
                        {isSignup ? "Sign up with Discord" : "Continue with Discord"}
                      </>
                    )}
                  </Button>
                  <p className="mt-2 text-center text-xs text-muted-foreground">
                    {isSignup
                      ? "Instant account — no password to set up."
                      : "One tap, no password to remember."}
                  </p>
                  <OrDivider>or {isSignup ? "sign up" : "continue"} with email</OrDivider>
                </div>
              )}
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
                    autoCapitalize="words"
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
                  enterKeyHint="go"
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

              {isSignup && (
                // 18+ platform notice. The enforced gate is the birthdate check
                // at onboarding (validateBirthdate); this is the honest heads-up.
                <p className="mt-4 text-center text-xs text-muted-foreground">
                  Char is for adults —{" "}
                  <span className="font-medium text-foreground">18 and older</span>. All
                  characters and conversations are AI-generated fiction. By signing up
                  you confirm you are at least 18 years old and agree to our{" "}
                  <MutedLink href="/terms">Terms</MutedLink>.
                </p>
              )}

              <p className="mt-6 text-center text-sm text-muted-foreground">
                {isSignup ? (
                  <>
                    Already have an account? <MutedLink href={toggleHref}>Sign in</MutedLink>
                  </>
                ) : (
                  <>
                    New to char? <MutedLink href={toggleHref}>Create an account</MutedLink>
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
