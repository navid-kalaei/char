// The client IP, for per-IP rate limiting — and the one dangerous thing about it.
//
// In production, char sits behind a host nginx that sets:
//
//     proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
//
// `$proxy_add_x_forwarded_for` **appends** the real peer to whatever XFF the client
// already sent. So a request arriving with a forged `X-Forwarded-For: 1.2.3.4`
// reaches us as:
//
//     X-Forwarded-For: 1.2.3.4, <the real client IP>
//                      ^^^^^^^  attacker-controlled     ^^^ added by OUR nginx
//
// The near-universal `xff.split(",")[0]` therefore reads the ATTACKER'S string and
// a per-IP limit becomes trivially bypassable — send a new fake leftmost IP on every
// request and each one looks like a fresh client. The only entries we can trust are
// the ones our own proxies appended, i.e. the RIGHTMOST ones. We walk from the right,
// skipping CHAR_TRUST_PROXY_HOPS - 1 entries for any additional reverse proxies in
// front of nginx (a CDN, say).
//
// The result is HASHED before it is stored: an IP is PII, and a rate-limit row does
// not need to be able to name anyone.

import { createHash } from "crypto";
import { numEnv } from "@/lib/env-flags";

/**
 * How many reverse proxies append to X-Forwarded-For before the request reaches the
 * app. 1 = just our nginx (the documented deployment). Behind a CDN that also
 * appends, this becomes 2. Set it WRONG and per-IP limiting is either spoofable (too
 * high) or lumps everyone behind the proxy together (too low) — so it is an explicit
 * knob, not a guess.
 */
const TRUST_PROXY_HOPS = Math.max(1, Math.floor(numEnv(process.env.CHAR_TRUST_PROXY_HOPS, 1)));

/**
 * The trustworthy client IP for `req`, or null when it can't be determined (a direct
 * connection with no proxy headers — e.g. local dev). Never throws.
 */
export function clientIp(req: Request): string | null {
  return clientIpFromHeaders(req.headers);
}

/**
 * The same extraction from a bare header bag — for server components, which
 * have `headers()` from next/headers but no `Request` (the slice-6a view
 * counter records during the page's own render). Same rules, one implementation.
 */
export function clientIpFromHeaders(headers: Pick<Headers, "get">): string | null {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    // Count from the RIGHT — see the header comment. Never `parts[0]`.
    const index = parts.length - TRUST_PROXY_HOPS;
    const candidate = parts[Math.max(0, index)];
    if (candidate) return candidate;
  }
  // Single-proxy fallbacks. These are set BY the proxy (not appended-to), so they
  // are not chain-forgeable the way XFF is.
  const real = headers.get("x-real-ip")?.trim();
  return real || null;
}

/**
 * A stable, non-reversible key for an IP, safe to persist in the rate-limit table.
 * Salted with the app secret so the hashes aren't a rainbow-table lookup of the
 * (small) IPv4 space.
 */
export function hashIp(ip: string): string {
  const salt = process.env.BETTER_AUTH_SECRET ?? "char-rate-limit";
  return createHash("sha256").update(`${salt}:${ip}`).digest("hex").slice(0, 32);
}

/** The rate-limit subject for a request's IP, or null when there's no usable IP. */
export function ipSubject(req: Request): string | null {
  const ip = clientIp(req);
  return ip ? hashIp(ip) : null;
}
