import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { auth } from "./auth";
import { touchUser } from "../presence";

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
 */

// Resolve the session fresh on every call. We deliberately do NOT wrap this in
// React's cache(): in route handlers cache() is not reliably request-scoped, and
// a memo that bleeds across requests would hand one user another's session — the
// exact isolation failure this whole system exists to prevent. auth.getSession
// reads a signed cookie (with Better Auth's short-lived cookie cache), so the
// per-call cost is negligible and correctness is absolute.
export async function getSession() {
  const session = await auth.api.getSession({ headers: await headers() });
  // Presence: stamp last-active for the resolved user. Throttled + fire-and-
  // forget inside touchUser, so this adds no latency to the request.
  if (session?.user?.id) touchUser(session.user.id);
  return session;
}

export async function getUserId(): Promise<string | null> {
  return (await getSession())?.user?.id ?? null;
}

/** Server components/pages: returns the user id or redirects to /login. */
export async function requireUserId(): Promise<string> {
  const session = await getSession();
  if (!session?.user) redirect("/login");
  return session.user.id;
}

/** Server components/pages: admin only, else redirect. */
export async function requireAdmin(): Promise<string> {
  const session = await getSession();
  if (!session?.user) redirect("/login");
  if ((session.user as { role?: string }).role !== "admin") redirect("/");
  return session.user.id;
}

/** Thrown by the API-side guard; mapped to a 401 by withUser. */
export class Unauthorized extends Error {
  constructor() {
    super("Unauthorized");
    this.name = "Unauthorized";
  }
}

/** Route handlers: returns the user id or throws Unauthorized (→ 401). */
export async function requireUserIdApi(): Promise<string> {
  const userId = await getUserId();
  if (!userId) throw new Unauthorized();
  return userId;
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
      throw err;
    }
    return handler(req, ctx, userId);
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
    if ((session.user as { role?: string }).role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return handler(req, ctx, session.user.id);
  };
}
