// Auth route/wire constants that BOTH the server guards and the client (and the
// edge-ish proxy) must agree on. They live in this pure leaf — no imports, no
// server-only deps — because `current-user.ts` pulls in Better Auth + the DB and
// must never be imported from `proxy.ts` or a "use client" module. Same reason
// CONSENT_COOKIE lives in `consent.ts`.

/**
 * Where accounts with a stored under-18 birthdate are sent. Char is an
 * 18+-only platform: new minors can't register (validateBirthdate), and
 * pre-existing minor accounts are locked out everywhere — pages redirect here,
 * API routes 403. The page itself is proxy-public and shows no user data.
 * Renaming the route means changing THIS constant, and nothing else.
 */
export const AGE_RESTRICTED_PATH = "/eighteen-plus";

/**
 * Where un-enrolled admins are sent to set up 2FA. settings/account is gated by
 * requireUserId (not requireAdmin), so this can't loop back on itself.
 */
export const ENROLL_2FA_PATH = "/settings/account?enroll=2fa";

/**
 * The `error` code a `withAdmin` route returns (403) when an admin hasn't
 * enrolled in required 2FA. The client matches on it to steer to enrollment,
 * so it is a wire contract, not a message — one literal, both sides.
 */
export const TWO_FACTOR_REQUIRED_CODE = "TwoFactorRequired";
