import type { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";

/**
 * Expire Better Auth's cookie session cache (auth.ts `cookieCache`, 5 min) so the
 * caller's NEXT `getSession()` reads through to the DB — required after any
 * mutation of a field the cache serves to a gate (handle → `needsOnboarding`,
 * name → AppNav).
 *
 * The ONE non-obvious requirement, and why this helper exists instead of two
 * inline `res.cookies.set` calls: on HTTPS the cookie is `__Secure-`-prefixed,
 * and browsers SILENTLY DISCARD a Set-Cookie for a `__Secure-*` name that lacks
 * the `Secure` attribute (RFC 6265bis cookie prefixes). An expiry sent with only
 * `path` worked in http dev and no-op'd in every real deployment — the stale
 * cache then bounced freshly-onboarded users back to /onboarding for up to five
 * minutes. Spreading the cookie's own attributes keeps `Secure` (and the rest)
 * exactly as Better Auth set them.
 */
export async function expireSessionCookieCache(res: NextResponse): Promise<void> {
  const { authCookies } = await auth.$context;
  const { name, attributes } = authCookies.sessionData;
  // Better Auth types sameSite as "Strict" | "Lax" | … while Next's cookie API
  // wants lowercase — normalize rather than cast the whole bag.
  const sameSite = attributes.sameSite
    ? (String(attributes.sameSite).toLowerCase() as "strict" | "lax" | "none")
    : undefined;
  res.cookies.set(name, "", {
    path: attributes.path,
    domain: attributes.domain,
    secure: attributes.secure,
    httpOnly: attributes.httpOnly,
    sameSite,
    maxAge: 0,
  });
}
