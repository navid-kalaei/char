import { betterAuth } from "better-auth";
import { admin } from "better-auth/plugins";
import { nextCookies } from "better-auth/next-js";
import { pgPool } from "./db";
import { provisionStUserAfterSignup } from "./st-provision";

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
    // No email server wired up yet — keep signup self-serve and immediate.
    // Tighten (verification, min length policy) when email delivery lands.
    requireEmailVerification: false,
    minPasswordLength: 8,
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
