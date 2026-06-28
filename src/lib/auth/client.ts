"use client";

import { createAuthClient } from "better-auth/react";
import { adminClient, twoFactorClient } from "better-auth/client/plugins";

/**
 * Browser-side Better Auth client. Talks to /api/auth/*. Same-origin, so no
 * baseURL needed. The admin plugin client mirrors the server admin plugin so
 * the /admin UI can call listUsers / banUser / etc.
 *
 * twoFactorClient mirrors the server two-factor plugin. Its onTwoFactorRedirect
 * fires when a sign-in succeeds on the password/Discord step but the account has
 * 2FA enabled: Better Auth withholds the session and we send the user to the
 * /two-factor challenge page to complete the second factor. A hard navigation is
 * used deliberately so the page (and its server session check) starts clean.
 */
export const authClient = createAuthClient({
  plugins: [
    adminClient(),
    twoFactorClient({
      onTwoFactorRedirect() {
        // Carry the original post-login destination through the challenge so the
        // user lands where they were headed (the /two-factor page sanitizes it).
        const next = new URLSearchParams(window.location.search).get("next");
        window.location.href = next
          ? `/two-factor?next=${encodeURIComponent(next)}`
          : "/two-factor";
      },
    }),
  ],
});

export const {
  signIn,
  signUp,
  signOut,
  useSession,
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
  twoFactor,
} = authClient;
