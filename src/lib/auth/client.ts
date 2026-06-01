"use client";

import { createAuthClient } from "better-auth/react";
import { adminClient } from "better-auth/client/plugins";

/**
 * Browser-side Better Auth client. Talks to /api/auth/*. Same-origin, so no
 * baseURL needed. The admin plugin client mirrors the server admin plugin so
 * the /admin UI can call listUsers / banUser / etc.
 */
export const authClient = createAuthClient({
  plugins: [adminClient()],
});

export const {
  signIn,
  signUp,
  signOut,
  useSession,
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
} = authClient;
