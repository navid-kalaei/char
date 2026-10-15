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

/**
 * The sign-in page and the one-time onboarding step (demographics, then the
 * @handle). A gate never redirects to either bare: it goes through
 * `loginPath()` / `onboardingPath()` (`lib/auth/gate-redirects.ts`), which
 * append `?next=<the page that was asked for>` so the user lands where they
 * were headed instead of on Discover.
 */
export const LOGIN_PATH = "/login";
export const ONBOARDING_PATH = "/onboarding";

/**
 * Request header the proxy stamps with the request's path + query, so a server
 * LAYOUT or guard (which Next gives no URL) can build a redirect that returns
 * the user to the page they asked for. The proxy SETS it (overwriting anything
 * a client sent), and the value only ever flows into `?next=`, which
 * `safeNextPath` sanitizes again on the other side.
 */
export const PATHNAME_HEADER = "x-char-pathname";

/**
 * The query flag the LAST onboarding step appends to its `next` so the landing
 * page throws the one-time welcome (`components/celebrations/celebrations.tsx`
 * reads it, fires, then strips it). A param, not a DB column: onboarding
 * completes in exactly one request by construction.
 */
export const WELCOME_PARAM = "welcome";
