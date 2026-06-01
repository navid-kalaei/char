import { betterAuth } from "better-auth";
import { admin } from "better-auth/plugins";
import { nextCookies } from "better-auth/next-js";
import { pgPool } from "./db";
import { provisionStUserAfterSignup } from "./st-provision";
import { sendEmail } from "../email/send";
import { resetPasswordEmail, verificationEmail } from "../email/templates";

/**
 * The single Better Auth instance — loob's source of truth for identity.
 *
 * Design notes that matter for data isolation:
 *  - The verified `session.user.id` produced here is the ONLY thing that ever
 *    scopes a user's data (filesystem dir + ST account). It is never taken from
 *    the request body/params. See lib/auth/current-user.ts.
 *  - The first account to register becomes the admin (see the create.before
 *    hook); everyone after is a normal user. Admins manage users at /admin.
 *  - On create we provision a matching SillyTavern account so the user gets an
 *    isolated ST data dir for their characters + BYOK secrets (st-provision.ts).
 */
const isProd = process.env.NODE_ENV === "production";

// Gate login on a confirmed email address. OFF by default so the zero-friction
// self-hosted / single-user flow is unchanged; flip REQUIRE_EMAIL_VERIFICATION=1
// (and mirror NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=1 for the UI) on any
// internet-facing instance. Requires email to be configured (RESEND_API_KEY).
const requireEmailVerification = process.env.REQUIRE_EMAIL_VERIFICATION === "1";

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
    sendResetPassword: async ({ user, url }) => {
      await sendEmail(resetPasswordEmail(user.email, url));
    },
  },

  // Email confirmation. Only has teeth when requireEmailVerification is on, but
  // we always wire the sender so the link works. sendOnSignUp mails the link at
  // registration; sendOnSignIn re-mails a fresh link if an unverified user tries
  // to log in; autoSignIn logs them in the moment they click it.
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    expiresIn: 60 * 60, // 1 hour
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmail(verificationEmail(user.email, url));
    },
  },

  // Per-IP throttle on auth endpoints, persisted in Postgres so it survives
  // restarts. Blunts password-guessing / signup abuse.
  rateLimit: {
    // Disable only for local isolation stress-testing (AUTH_DISABLE_RATELIMIT=1).
    enabled: !process.env.AUTH_DISABLE_RATELIMIT,
    storage: "database",
    window: 60,
    max: 20,
  },

  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    updateAge: 60 * 60 * 24, // refresh once per day of activity
    // Short-lived signed cookie cache so middleware can do an optimistic check
    // without a DB round-trip on every navigation (validated again in handlers).
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },

  advanced: {
    cookiePrefix: "loob",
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
        before: async (user) => {
          const { rows } = await pgPool.query<{ count: string }>(
            'SELECT count(*)::text AS count FROM "user"'
          );
          const isFirst = (rows[0]?.count ?? "0") === "0";
          return { data: { ...user, role: isFirst ? "admin" : "user" } };
        },
        // Provision the user's isolated ST account. Best-effort + idempotent:
        // a lazy fallback in st-provision re-runs this on first ST touch if the
        // hook ever fails, so a transient ST hiccup can't strand a loob user.
        after: async (user) => {
          await provisionStUserAfterSignup(user.id).catch((err) => {
            console.error("[auth] ST provisioning failed for", user.id, err);
          });
        },
      },
    },
  },

  plugins: [
    admin({
      defaultRole: "user",
      adminRoles: ["admin"],
    }),
    // nextCookies must be LAST so it can flush Set-Cookie from server actions.
    nextCookies(),
  ],
});

export type Auth = typeof auth;
