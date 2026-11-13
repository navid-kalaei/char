import { betterAuth } from "better-auth";
import { twoFactorLockedByPrivate } from "@/lib/privacy/entitlement";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { admin, captcha, twoFactor } from "better-auth/plugins";
import { nextCookies } from "better-auth/next-js";
import { count } from "drizzle-orm";
import { z } from "zod";
import { isValidGender, UNDERAGE_ERROR, validateBirthdate } from "@/lib/auth/demographics";
import { pgPool } from "@/lib/auth/db";
import { db } from "@/db/index";
// `user` is Better-Auth-owned (excluded from the schema barrel) but still has a
// typed handle here for the query builder.
import { user } from "@/db/schema/auth";
import { retireDeletedUser } from "@/lib/auth/account-cleanup";
import { activeHoldForUser } from "@/lib/community/legal-hold";
import { reportError } from "@/lib/report-error";
import { sendDeletionReceipt } from "@/lib/auth/deletion-email";
import { getRefundableSplit } from "@/lib/billing/refund-on-delete";
import { ensureSignupGrant } from "@/lib/billing/promo/signup-grant";
import { REFUND_REQUESTED_HEADER } from "@/lib/billing/refund-policy";
import { truthyEnv } from "@/lib/env-flags";
import { BANNED_USER_MESSAGE } from "@/lib/auth/auth-errors";
import { newPublicId } from "@/lib/short-id";
import {
  deliverEmailVerification,
  deliverPasswordReset,
  deliverTwoFactorOtp,
  greetableFrom,
} from "@/lib/auth/auth-emails";

/**
 * The single Better Auth instance — char's source of truth for identity.
 *
 * Design notes that matter for data isolation:
 *  - The verified `session.user.id` produced here is the ONLY thing that ever
 *    scopes a user's data. It is never taken from the request body/params.
 *    See lib/auth/current-user.ts.
 *  - The first account to register becomes the admin (see the create.before
 *    hook); everyone after is a normal user. Admins manage users at /admin.
 */
const isProd = process.env.NODE_ENV === "production";

// Gate login on a confirmed email address. OFF by default so the zero-friction
// self-hosted / single-user flow is unchanged; flip REQUIRE_EMAIL_VERIFICATION=1
// (and mirror NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=1 for the UI) on any
// internet-facing instance. Requires email to be configured (RESEND_API_KEY).
const requireEmailVerification = truthyEnv(process.env.REQUIRE_EMAIL_VERIFICATION);

// Cloudflare Turnstile bot protection. Only wired when the secret is present, so
// local dev (no key) is unchanged. The matching NEXT_PUBLIC_TURNSTILE_SITE_KEY
// drives the browser widget; both must be set together. When enabled, the
// captcha plugin verifies the token server-side BEFORE the handler runs, so a
// bot can't bypass it by POSTing the API directly. By default it guards exactly
// the abused endpoints: /sign-up/email, /sign-in/email, /request-password-reset.
// CAPTCHA is enforced in production only. Local dev is never blocked even when
// the secret is present (it usually is, for testing the funnel), so signing in
// against a dev server doesn't require a Turnstile token. Set
// NEXT_PUBLIC_FORCE_CAPTCHA=1 to exercise the real gate locally (one flag drives
// both this server gate and the client widget in components/auth/turnstile.tsx).
const turnstileSecretRaw = process.env.TURNSTILE_SECRET_KEY?.trim();
const captchaEnabled =
  !!turnstileSecretRaw &&
  (process.env.NODE_ENV === "production" || truthyEnv(process.env.NEXT_PUBLIC_FORCE_CAPTCHA));
const turnstileSecret = captchaEnabled ? turnstileSecretRaw : undefined;

// Discord social login. Only wired when BOTH the OAuth client id and secret are
// present, so an instance without a Discord app behaves exactly as before (the
// browser hides the button via the NEXT_PUBLIC mirror). Create the app at
// https://discord.com/developers, add the redirect URI
// `${BETTER_AUTH_URL}/api/auth/callback/discord`, and request the default
// `identify email` scopes. Discord returns a VERIFIED email, which is why we let
// it link to an existing email/password account below (see accountLinking).
const discordClientId = process.env.DISCORD_CLIENT_ID?.trim();
const discordClientSecret = process.env.DISCORD_CLIENT_SECRET?.trim();
const discordAuthEnabled = !!(discordClientId && discordClientSecret);

export const auth = betterAuth({
  database: pgPool,
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",

  // Origins allowed to call the auth endpoints. In production, lock this to the
  // real app origin(s) via BETTER_AUTH_TRUSTED_ORIGINS (comma-separated); the
  // baseURL origin is always trusted. In dev we additionally trust localhost on
  // any port so `next dev -p <whatever>` and the test harness just work.
  trustedOrigins: (request) => {
    const configured = (process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const origin = request?.headers?.get("origin");
    if (!isProd && origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      return [...configured, origin];
    }
    return configured;
  },

  emailAndPassword: {
    enabled: true,
    // Signup is self-serve and immediate unless REQUIRE_EMAIL_VERIFICATION is on,
    // in which case the user must confirm their email before a session is issued.
    requireEmailVerification,
    minPasswordLength: 8,
    // Self-serve password reset. Better Auth mints a single-use token and calls
    // this with the ready-to-use reset URL (points at /reset-password via the
    // client's redirectTo). Sending is best-effort: if email isn't configured
    // sendEmail no-ops, and we never reveal to the client whether the address
    // exists (no account enumeration). Token lifetime kept short below.
    resetPasswordTokenExpiresIn: 60 * 60, // 1 hour
    // Pre-auth + enumeration-sensitive: a delivery failure is swallowed so the
    // response shape is identical whether or not the address exists. See
    // deliverPasswordReset in auth-emails.ts.
    sendResetPassword: async ({ user, url }) => {
      await deliverPasswordReset(user.email, url, greetableFrom(user));
    },
  },

  // One-tap sign up / sign in with Discord. Present only when the OAuth app is
  // configured; otherwise the key is omitted and the instance stays email-only.
  // A Discord signup flows through the SAME user.create hook below, so it gets
  // the first-user-admin role assignment just like an email signup. The
  // redirect/callback lives at /api/auth/callback/discord.
  ...(discordAuthEnabled
    ? {
        socialProviders: {
          discord: {
            // Both are non-empty whenever this block is spread (discordAuthEnabled
            // is `!!(discordClientId && discordClientSecret)`) — the config accepts
            // the undefined-able type directly, so no assertion is needed to say so.
            clientId: discordClientId,
            clientSecret: discordClientSecret,
          },
        },
        // Discord verifies emails, so it's safe to auto-link: a user who first
        // signed up with email/password can later "Continue with Discord" on the
        // same address and get linked instead of hitting an "account exists"
        // wall. Linking is restricted to this trusted provider.
        account: {
          accountLinking: {
            enabled: true,
            trustedProviders: ["discord"],
          },
        },
      }
    : {}),

  // Email confirmation. Only has teeth when requireEmailVerification is on, but
  // we always wire the sender so the link works. sendOnSignUp mails the link at
  // registration; sendOnSignIn re-mails a fresh link if an unverified user tries
  // to log in; autoSignIn logs them in the moment they click it.
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    expiresIn: 60 * 60, // 1 hour
    // Same anti-enumeration handling as password reset (sendOnSignIn re-mails to
    // an existing address; a failure must not distinguish real from fake).
    sendVerificationEmail: async ({ user, url }) => {
      await deliverEmailVerification(user.email, url, greetableFrom(user));
    },
    // One of the two moments the welcome credit can become due (the other is
    // onboarding completion). A no-op unless the user is ALSO onboarded;
    // never throws, so it cannot fail the verification redirect.
    afterEmailVerification: async (verified) => {
      await ensureSignupGrant(verified.id);
    },
  },

  // Per-IP throttle on auth endpoints, persisted in Postgres so it survives
  // restarts. Blunts password-guessing / signup abuse.
  rateLimit: {
    // Disable only for local isolation stress-testing (AUTH_DISABLE_RATELIMIT=1).
    // truthyEnv so =0/=false/=off can never read as "disable" — a raw truthiness
    // check turned rate limiting OFF for any non-empty value, including "0".
    enabled: !truthyEnv(process.env.AUTH_DISABLE_RATELIMIT),
    storage: "database",
    window: 60,
    max: 20,
    // The global 20/min is fine for chatty session checks, but far too loose for
    // the endpoints bots target. Tighten the costly ones to a per-IP hourly cap:
    // each signup writes a user row, and each reset
    // request sends a real (rate-limited, quota-burning) email. These are EXACT
    // path matches against the path after /api/auth.
    customRules: {
      "/sign-up/email": { window: 60 * 60, max: 5 }, // 5 new accounts / IP / hour
      "/request-password-reset": { window: 60 * 60, max: 5 }, // 5 reset mails / IP / hour
      "/forget-password": { window: 60 * 60, max: 5 }, // legacy alias of the above
      "/sign-in/email": { window: 60, max: 10 }, // slow brute-force without hurting real logins
    },
  },

  user: {
    // Self-collected demographics. Neither Discord OAuth (identify+email scope)
    // nor email/password signup reveals a user's age or gender — Discord exposes
    // no birthday and has no gender concept at all — so the ONLY way to know
    // them is to ask. We collect them once via the post-login onboarding gate
    // (/onboarding), which catches Discord users too since they never see the
    // signup form. `birthdate` is stored as an ISO "YYYY-MM-DD" string and age
    // is derived on read so it never goes stale; `gender` is a free-ish string
    // constrained to a known set. input:true lets updateUser write them from
    // the user's own session.
    //
    // The `validator.input` schemas run inside Better Auth's parseUserInput on
    // BOTH create and update — i.e. on the generic POST /api/auth/update-user
    // endpoint and on sign-up field smuggling, not just our /api/onboarding
    // route. Without them, any logged-in client could write an arbitrary
    // birthdate and sidestep the 18+ floor (validateBirthdate). Char is an
    // 18+-only platform, so the floor must hold at EVERY write path.
    additionalFields: {
      birthdate: {
        type: "string",
        required: false,
        input: true,
        validator: {
          input: z.custom<string>((v) => validateBirthdate(v).ok, {
            message: `Enter a valid date of birth. ${UNDERAGE_ERROR}`,
          }),
        },
      },
      gender: {
        type: "string",
        required: false,
        input: true,
        validator: {
          input: z.custom<string>((v) => isValidGender(v), {
            message: "Select an option for gender.",
          }),
        },
      },
      // The permanent community @handle (migration 0024). Declared here ONLY so it
      // rides `session.user` — that is what lets the onboarding gate predicate stay
      // synchronous across its four mount points.
      //
      // `input: false` is the security half, and it is deliberately stricter than
      // birthdate's validator+immutability-hook pair: Better Auth's parseInputData
      // REJECTS an input:false field outright ("handle is not allowed to be set"),
      // so POST /api/auth/update-user and sign-up field smuggling cannot write a
      // handle at all. The single writer is claimHandle() in
      // src/lib/community/handles.ts, whose UPDATE carries `WHERE handle IS NULL`.
      // Making this `input: true` would open a write path around the syntax /
      // reserved-word / set-once checks — don't.
      handle: {
        type: "string",
        required: false,
        input: false,
      },
      // The humane user ref (migration 0060) — the `[id]` segment of every admin
      // URL, page and API alike. Declared here for two reasons: it is what maps
      // the camelCase field to the snake_case column on Better Auth's own INSERT
      // (the create hook below supplies the value), and it makes the ref ride
      // `session.user` so a surface that needs it never re-queries.
      //
      // `input: false` for the same reason as `handle`: parseInputData REJECTS an
      // input:false field outright, so neither POST /api/auth/update-user nor
      // sign-up field smuggling can set or move a user's ref. The only writer is
      // the create hook.
      shortId: {
        type: "string",
        required: false,
        input: false,
        fieldName: "short_id",
      },
    },
    // Self-serve account deletion from /settings/account. Better Auth verifies
    // the user's password against THEIR OWN session-derived id (no client-named
    // userId anywhere) and removes the user + session + account rows — so login
    // fails and the email can re-register as a brand-new account. The hook then
    // RETIRES (not purges) everything outside the auth DB: a deletion tombstone
    // is written so admins can still map the opaque id to who owned it, while the
    // user's chats/characters stay inspectable. See account-cleanup.ts.
    deleteUser: {
      enabled: true,
      // L1 door 2: under a legal hold the account must not be deleted — the hard
      // delete drops the user row (email, signup time: what a report files) and
      // retireDeletedUser immediately purges llm_task_run + user_secret. Refused
      // BEFORE anything is touched, with a message that never says why (the
      // Canadian MRA forbids tipping the user off).
      beforeDelete: async (user) => {
        if (await activeHoldForUser(user.id)) {
          reportError("legal-hold/gate", new Error("account deletion refused under legal hold"), { door: "deleteUser", userId: user.id }, "warning");
          throw new APIError("FORBIDDEN", {
            message: "Your account can't be deleted right now. Please contact support.",
          });
        }
      },
      afterDelete: async (user, request) => {
        // The dialog's "refund to my original payment method" choice rides as
        // a header (the body schema drops unknown keys). `request` is absent
        // for a server-side auth.api.deleteUser — then no refund was asked for.
        const refundRequested = request?.headers.get(REFUND_REQUESTED_HEADER) === "1";
        // The wallet survives deletion (a financial record), so the split is a
        // normal read by the old id; read it ONCE for the tombstone and the
        // receipt. null = couldn't read — the tombstone says so and the alert
        // still fires when a refund was asked for.
        const refund = await getRefundableSplit(user.id).catch((err: unknown) => {
          console.error("[auth] refund split unavailable for", user.id, err);
          return null;
        });
        // Retirement and the receipt are independent and both best-effort.
        await Promise.all([
          retireDeletedUser(user, { refundRequested, refund }).catch((err) => {
            console.error("[auth] post-delete retirement failed for", user.id, err);
          }),
          sendDeletionReceipt(user, { refundRequested, refund }),
        ]);
      },
    },
  },

  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    updateAge: 60 * 60 * 24, // refresh once per day of activity
    // Short-lived signed cookie cache so middleware can do an optimistic check
    // without a DB round-trip on every navigation (validated again in handlers).
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },

  advanced: {
    cookiePrefix: "char",
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: "lax",
      secure: isProd,
    },
  },

  databaseHooks: {
    user: {
      create: {
        // First registrant is the admin; everyone else is a normal user.
        // (Low-concurrency bootstrap moment — a simultaneous double-signup race
        // is acceptable for a self-hosted instance; promote/demote at /admin.)
        //
        // This is also the ONE mint site for `shortId` (migration 0060), the ref
        // every admin URL carries. It rides this hook rather than a column
        // DEFAULT because a SQL default would have to duplicate short-id.ts's
        // alphabet in live schema — frozen-history duplication inside a migration
        // is fine, a permanent one is fragility rule 3. The column is NOT NULL
        // with a unique index, so a mint that ever failed to happen is an INSERT
        // error at signup, never a silently ref-less user.
        before: async (newUser) => {
          const [row] = await db.select({ n: count() }).from(user);
          // count() always returns one row; guard fail-closed (throw, don't
          // default to admin) so a missing row can never grant admin.
          if (!row) throw new Error("Failed to count users for admin bootstrap");
          const isFirst = row.n === 0;
          return {
            data: { ...newUser, role: isFirst ? "admin" : "user", shortId: newPublicId() },
          };
        },
      },
      update: {
        // Birthdate is written once (at onboarding) and never self-edited: with
        // the 18+ validator above a minor can't be WRITTEN, but without this a
        // stored minor could still age themselves up via POST /api/auth/update-user
        // with a fake adult date. Path-gated to /update-user, where
        // ctx.context.session is the CALLER's own session (the admin plugin's
        // user-management endpoints run under the admin's session and must not
        // be blocked by the admin's own birthdate).
        //
        // MUST throw, never `return false`: updateWithHooks maps false → null,
        // and update-user then refreshes the session cookie from
        // {...session.user, ...input} — poisoning the cookie cache with the
        // very value we rejected.
        before: async (data, ctx) => {
          const next = data.birthdate;
          if (next === undefined || ctx?.path !== "/update-user") return;
          const current: unknown = ctx.context.session?.user?.birthdate;
          if (typeof current === "string" && current !== "" && current !== next) {
            throw new APIError("BAD_REQUEST", {
              message: "Date of birth can't be changed. Contact support if it was entered incorrectly.",
            });
          }
        },
      },
    },
  },

  hooks: {
    // Private chats keep 2FA on (private-encrypted-chats.md §11.2): disabling it
    // is refused while a Privacy Pass is active/in grace or the account owns any
    // private chat. MUST throw (never `return false` — see the user-update hook
    // above and auth.md: a false return poisons the session cookie cache).
    // Identity is the caller's own session; the endpoint re-checks it anyway.
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/two-factor/disable") return;
      const session = await getSessionFromCtx(ctx);
      if (!session) return; // the endpoint itself answers 401
      if (await twoFactorLockedByPrivate(session.user.id)) {
        throw new APIError("FORBIDDEN", {
          message:
            "Two-factor authentication stays on while you have Private or private chats. Delete your private chats (and let Private end) to turn it off.",
        });
      }
    }),
  },

  plugins: [
    admin({
      defaultRole: "user",
      adminRoles: ["admin"],
      // Shown on a password sign-in; the Discord path maps BANNED_USER to the
      // same constant (auth-errors.ts). No "contact support" — there's no channel.
      bannedUserMessage: BANNED_USER_MESSAGE,
    }),
    // Two-factor authentication. Optional opt-in for every user; ENFORCED for
    // admins (see requireAdmin in current-user.ts). Enabling it provisions a
    // TOTP secret + one-time backup codes; at sign-in Better Auth withholds the
    // session and the client redirects to /two-factor (see client.ts). Two
    // second-factor methods are offered there, both from this one plugin:
    //   • Authenticator app (TOTP) — the primary method set up at enroll time.
    //   • Email code (OTP)         — a fallback delivered via our Resend sender.
    //   • Backup codes             — printed once at enroll time.
    // The TOTP `secret` is encrypted at rest with BETTER_AUTH_SECRET. A new
    // `twoFactor` table + a `twoFactorEnabled` flag on `user` are created by
    // `@better-auth/cli migrate` (run via `npm run db:setup`) — there is no
    // hand-written Drizzle migration for it (Better Auth owns its own tables).
    //
    // allowPasswordless: Discord-only accounts have no password to confirm with,
    // so we let them enroll/manage 2FA without one. Email/password users still
    // must supply their password (Better Auth enforces this only when a
    // credential account exists). This keeps admin enforcement from locking out
    // a Discord-only admin who can't produce a password.
    twoFactor({
      issuer: "Char",
      allowPasswordless: true,
      otpOptions: {
        // Email codes are valid for 5 minutes; 6 digits, 5 attempts (defaults).
        period: 5,
        // Reuse char's one email seam (Resend-backed; no-ops if unconfigured).
        // Unlike the pre-auth flows, a failure here is surfaced (generic, never
        // the raw provider string) so a stranded user isn't left silently
        // without a code. See deliverTwoFactorOtp in auth-emails.ts.
        sendOTP: async ({ user, otp }) => {
          await deliverTwoFactorOtp(user.email, otp);
        },
      },
    }),
    // Turnstile gate on signup / sign-in / password-reset. Added only when a
    // secret is configured so unconfigured (local) instances behave as before.
    ...(turnstileSecret
      ? [captcha({ provider: "cloudflare-turnstile", secretKey: turnstileSecret })]
      : []),
    // nextCookies must be LAST so it can flush Set-Cookie from server actions.
    nextCookies(),
  ],
});
