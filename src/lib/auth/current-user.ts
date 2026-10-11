import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/index";
import { user as userTable } from "@/db/schema/auth";
import { auth } from "@/lib/auth/auth";
import { AGE_RESTRICTED_PATH, ENROLL_2FA_PATH, TWO_FACTOR_REQUIRED_CODE } from "@/lib/auth/auth-paths";
import { loginPath } from "@/lib/auth/gate-redirects";
import { isMinor, UNDERAGE_ERROR } from "@/lib/auth/demographics";
import { touchUser } from "@/lib/auth/presence";
import { LegalHoldError, legalHoldResponse } from "@/lib/community/legal-hold";

/**
 * The single source of request identity. `userId` is ALWAYS read from the
 * verified session here — never from a request body, query param, or path. That
 * is the invariant the whole isolation model rests on: there is no code path
 * where one user can name another user's id.
 *
 * Usage:
 *   - Server components / pages:  const userId = await requireUserId()
 *   - Route handlers:             wrap with withUser, or await requireUserIdApi()
 *   - Admin-only route handlers:  wrap with withAdmin
 *   - Admin-only pages:           const userId = await requireAdmin()
 *
 * Every lib function that touches user data takes this `userId` as its first
 * argument (explicit threading — greppable + type-checked).
 *
 * **This module is REQUEST-SCOPED.** It imports `next/headers`, so nothing in
 * it works — or ever could work — outside a Next request. Pure ADDRESSING
 * helpers (`user.short_id` ↔ uuid) therefore live next door in
 * `lib/auth/user-refs.ts`: they are a different concern, and store modules the
 * `.ts` suites import need them without a request context. Keep that split.
 *
 * The `next/headers` import no longer breaks those suites at IMPORT time — the
 * script loader stubs it (`scripts/stubs/next-headers.mjs`) — but the stub
 * THROWS the moment a session function is actually called, which is the honest
 * answer: there is no session to read. Reach for `user-refs.ts` or drive the
 * route over HTTP instead.
 */

// Resolve the session fresh on every call. We deliberately do NOT wrap this in
// React's cache(): in route handlers cache() is not reliably request-scoped, and
// a memo that bleeds across requests would hand one user another's session — the
// exact isolation failure this whole system exists to prevent. auth.getSession
// reads a signed cookie (with Better Auth's short-lived cookie cache), so the
// per-call cost is negligible and correctness is absolute.
export async function getSession() {
  const session = await auth.api.getSession({ headers: await headers() });
  // The BAN gate (community §5, slice 7a). Better Auth's cookie cache means a
  // resolved session may not have touched the database for up to its TTL — so
  // `banUser` deleting the session rows only reached an OPEN tab minutes later.
  // A moderation lock that lags is a lock that lets the abuse continue, so the
  // flag is re-read here, at the ONE place every identity resolution flows
  // through (withUser, withAdmin, requireUserId, and the getSession-direct
  // routes alike). Cost: a single-column PK lookup (self-evidently an index
  // scan) on requests that already run many queries; a thrown DB error
  // propagates like any other infrastructure failure — never fail-open.
  if (session?.user?.id) {
    const rows = await db
      .select({ banned: userTable.banned })
      .from(userTable)
      .where(eq(userTable.id, session.user.id))
      .limit(1);
    const row = rows[0];
    // No row (account deleted mid-cache) or banned → no session. Treated as
    // signed-out everywhere; a sign-in attempt then gets Better Auth's own
    // banned refusal, which is where the "you are banned" message lives.
    if (!row || row.banned) return null;
  }
  // Presence: stamp last-active for the resolved user. Throttled + fire-and-
  // forget inside touchUser, so this adds no latency to the request.
  if (session?.user?.id) touchUser(session.user.id);
  return session;
}

/**
 * `getSession()` STARTED, not awaited — for a page that needs the session late
 * but can begin resolving it immediately (the public share-link pages: c/, u/,
 * p/, s/). Await the returned promise where the value is first used.
 *
 * The `.catch` is the whole reason this is a function rather than a bare call.
 * Those pages all have exits between the start and the await — `notFound()`, a
 * tombstone `return`, the canonical-slug `permanentRedirect()` that fires on
 * every non-canonical shared link — and on any of them the promise is left
 * floating. `getSession` is explicitly allowed to REJECT (the ban gate's DB read
 * never fails open), so without a handler attached a rejected session read on an
 * exit path becomes an unhandled rejection. Attaching one here does not swallow
 * anything: the returned promise still rejects when awaited, on the paths that
 * actually use the value.
 */
export function prefetchSession(): ReturnType<typeof getSession> {
  const pending = getSession();
  pending.catch(() => {});
  return pending;
}

export async function getUserId(): Promise<string | null> {
  return (await getSession())?.user?.id ?? null;
}

/**
 * The account display name for a userId — the fallback `{{user}}` resolves to
 * when no persona is active (see `resolveUserName` in prompts/speaker-names.ts).
 *
 * A by-id lookup rather than a session read on purpose: the background memory
 * jobs have a userId and no request, and a single-column PK select is cheap
 * enough to fold into a fetch that is already running. Returns null when the
 * row is gone, so the caller falls through the same chain as an empty name.
 */
export async function accountDisplayName(userId: string): Promise<string | null> {
  const rows = await db
    .select({ name: userTable.name })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);
  return rows[0]?.name ?? null;
}

/** Server components/pages: returns the user id or redirects to /login. */
export async function requireUserId(): Promise<string> {
  const session = await getSession();
  if (!session?.user) redirect(await loginPath());
  if (isMinor(session.user)) redirect(AGE_RESTRICTED_PATH);
  return session.user.id;
}

// The bits of session.user we read for authorization. `role` is typed by the
// Better Auth `admin` plugin and `twoFactorEnabled` by the `twoFactor` plugin —
// both are already present on `session.user` with NO cast (see auth.ts). This is
// the documented authorization surface: the exported helpers below take exactly
// these fields, and a real `session.user` assigns to it structurally.
type AuthzUser = { role?: string | null; twoFactorEnabled?: boolean | null };

/**
 * Whether this user is REQUIRED to have two-factor enrolled (as opposed to it
 * being an optional opt-in). 2FA is optional for normal users; today the only
 * mandatory cohort is admins, who hold elevated, destructive powers.
 *
 * FUTURE: once the privacy feature ships, users on a "privacy bundle" must also
 * enroll. Extend this predicate then (it's the single chokepoint) — e.g.
 * `|| user.privacyBundle === true`. See the `two-factor-auth` project memory.
 * Enforcing it for normal users will also mean gating requireUserId/withUser,
 * not just the admin guards below.
 */
function twoFactorRequired(user: AuthzUser): boolean {
  return user.role === "admin";
}

/** True when the user must enroll in 2FA but hasn't yet (e.g. an admin with 2FA off). */
export function needsTwoFactorEnrollment(user: AuthzUser): boolean {
  return twoFactorRequired(user) && !user.twoFactorEnabled;
}

/**
 * True when the user is an admin who may ACTUALLY exercise admin powers — i.e.
 * admin AND has satisfied the 2FA requirement. Use this for any admin
 * authorization decision made OUTSIDE `withAdmin`/`requireAdmin` (a `getSession()`
 * + inline `role === "admin"` branch in a `withUser`/`getSession` route). Those
 * guards do NOT check 2FA, so a raw `role === "admin"` check there lets an
 * un-enrolled admin keep admin powers and bypass the 2FA gate. `isActiveAdmin`
 * closes that: an un-enrolled admin is treated as a normal user for elevation.
 */
export function isActiveAdmin(user: AuthzUser | null | undefined): boolean {
  return !!user && user.role === "admin" && !needsTwoFactorEnrollment(user);
}

/** Server components/pages: admin only, else redirect. */
export async function requireAdmin(): Promise<string> {
  const session = await getSession();
  if (!session?.user) redirect(await loginPath());
  const user = session.user;
  if (isMinor(user)) redirect(AGE_RESTRICTED_PATH);
  if (user.role !== "admin") redirect("/");
  // Admins must have 2FA on. Bounce them to set it up before they can touch the
  // admin surface (the enrollment page itself is not admin-gated, so reachable).
  if (needsTwoFactorEnrollment(user)) redirect(ENROLL_2FA_PATH);
  return session.user.id;
}

/** Thrown by the API-side guard; mapped to a 401 by withUser. */
class Unauthorized extends Error {
  constructor() {
    super("Unauthorized");
    this.name = "Unauthorized";
  }
}

/**
 * Thrown for a stored-minor account; mapped to a 403 by withUser/withAdmin.
 * The layouts redirect minors to /eighteen-plus, but a live session can hit
 * /api/* directly — the 18+ invariant must hold at the API chokepoint too,
 * not only in page gates.
 */
class AgeRestricted extends Error {
  constructor() {
    super("Age restricted");
    this.name = "AgeRestricted";
  }
}

/**
 * The 403 a stored-minor account gets from any API route. Exported for the few
 * getSession-direct routes (multipart/raw-body exceptions) that can't use
 * withUser — they must apply the same 18+ invariant beside their 401s.
 */
export function ageRestrictedResponse(): Response {
  return NextResponse.json(
    { error: UNDERAGE_ERROR, code: "age_restricted" },
    { status: 403 }
  );
}

/**
 * Direct-use API guard (routes that need the session anyway use getSession +
 * their own checks): returns the user id or throws Unauthorized (→ 401) /
 * AgeRestricted (→ 403).
 */
async function requireUserIdApi(): Promise<string> {
  const session = await getSession();
  if (!session?.user) throw new Unauthorized();
  if (isMinor(session.user)) throw new AgeRestricted();
  return session.user.id;
}

type RouteCtx = { params: Promise<Record<string, string | string[]>> };
type Handler<C extends RouteCtx = RouteCtx> = (
  req: Request,
  ctx: C,
  userId: string
) => Promise<Response> | Response;

/**
 * Wrap a route handler so it runs only for an authenticated user, with the
 * verified `userId` passed as the third arg. Unauthorized → 401 JSON.
 *
 *   export const GET = withUser(async (req, { params }, userId) => { ... });
 */
export function withUser<C extends RouteCtx = RouteCtx>(handler: Handler<C>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    let userId: string;
    try {
      userId = await requireUserIdApi();
    } catch (err) {
      if (err instanceof Unauthorized) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (err instanceof AgeRestricted) {
        return ageRestrictedResponse();
      }
      throw err;
    }
    try {
      return await handler(req, ctx, userId);
    } catch (err) {
      // L1: a store function refused under a legal hold. ONE mapping for every
      // route, so no door can forget it — generic 409, never "legal hold".
      if (err instanceof LegalHoldError) return legalHoldResponse();
      throw err;
    }
  };
}

/**
 * Like {@link withUser}, but the caller must also be an admin. Unauthenticated
 * → 401, authenticated-but-not-admin → 403.
 * The verified admin's `userId` is passed as the third arg.
 *
 *   export const POST = withAdmin(async (req, { params }, userId) => { ... });
 */
export function withAdmin<C extends RouteCtx = RouteCtx>(handler: Handler<C>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    const session = await getSession();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const user = session.user;
    if (isMinor(user)) {
      return ageRestrictedResponse();
    }
    if (user.role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    // Defense in depth: an admin who hasn't enrolled in required 2FA can't hit
    // admin APIs directly either. The 2FA enrollment endpoints live under
    // /api/auth/two-factor/* (not this guard), so this can't block setup.
    if (needsTwoFactorEnrollment(user)) {
      return NextResponse.json(
        {
          error: TWO_FACTOR_REQUIRED_CODE,
          detail: "Enroll in two-factor authentication to continue.",
        },
        { status: 403 }
      );
    }
    return handler(req, ctx, session.user.id);
  };
}
