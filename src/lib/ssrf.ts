// SSRF guard for server-side fetches of USER-SUPPLIED URLs (Phase 4d import-by-URL).
//
// When char fetches a remote card URL itself (no longer via ST), a user could
// point it at internal infrastructure (cloud metadata, localhost services,
// private ranges). Defense is layered:
//   1. checkPublicUrl  — fast, sync, structural: rejects non-http(s) schemes and
//      private/loopback/link-local IP *literals* (incl. IPv4-mapped IPv6 and the
//      decimal/hex/octal IPv4 forms WHATWG-URL already folds to dotted-quad).
//   2. assertPublicUrl — async: resolves the hostname (node:dns) and rejects if
//      ANY resolved address is private. This closes basic DNS-rebinding (a public
//      hostname whose A/AAAA record points inward) and any literal encoding that
//      slips past the structural check, since the *resolved* IP is authoritative.
//   3. safeFetch       — follows redirects manually, re-running assertPublicUrl on
//      every hop, so a public URL can't 302 into 169.254.169.254 / localhost.
//
// Residual (documented follow-up): a narrow TOCTOU window remains — assertPublicUrl
// resolves the name, then fetch() resolves it again, so a hostile resolver could
// flip the answer between the two lookups. Full closure needs resolve-then-pin
// (fetch the exact vetted IP with a custom dispatcher); deferred as heavier.
//
// Deliberately separate from the INFERENCE reverse-proxy path, which legitimately
// targets localhost/private model servers and must NOT be IP-blocked (see the
// security-model memo).

import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

const PRIVATE_V4 =
  /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.)/;

/** Thrown by safeFetch when a URL (or a redirect hop) fails the SSRF guard. */
export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}

/** Decode the two hex groups of an IPv4-mapped IPv6 tail (e.g. "7f00:1") to dotted-quad. */
function mappedHexToV4(tail: string): string | null {
  const groups = tail.split(":");
  if (groups.length !== 2) return null;
  const [hiStr, loStr] = groups;
  if (hiStr === undefined || loStr === undefined) return null;
  const hi = parseInt(hiStr, 16);
  const lo = parseInt(loStr, 16);
  if (!Number.isInteger(hi) || !Number.isInteger(lo) || hi < 0 || lo < 0 || hi > 0xffff || lo > 0xffff) {
    return null;
  }
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * Is this address literal a private/loopback/link-local/ULA address? Accepts
 * IPv4, IPv6, and IPv4-mapped IPv6 in either textual form (::ffff:127.0.0.1 or
 * ::ffff:7f00:1). Non-IP strings (hostnames) return false — resolve them first.
 */
export function isPrivateAddr(addr: string): boolean {
  const h = addr.trim().toLowerCase().replace(/^\[|\]$/g, ""); // strip IPv6 brackets
  // Unwrap IPv4-mapped IPv6 to its embedded v4 before range-testing.
  const mapped = /^::ffff:(.+)$/.exec(h);
  if (mapped) {
    const tail = mapped[1];
    if (tail !== undefined) {
      const v4 = isIP(tail) === 4 ? tail : mappedHexToV4(tail);
      if (v4) return PRIVATE_V4.test(v4);
    }
  }
  const kind = isIP(h);
  if (kind === 4) return PRIVATE_V4.test(h);
  if (kind === 6) {
    // IPv6 loopback / link-local / unique-local.
    return h === "::1" || h.startsWith("fe80:") || /^f[cd]/.test(h);
  }
  return false;
}

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local")) {
    return true;
  }
  if (isIP(h)) return isPrivateAddr(h);
  return false;
}

/**
 * Structural (sync) validation of a user-supplied URL: http(s) scheme and a host
 * that isn't a private/loopback literal. Returns the parsed URL or an error
 * message. Prefer assertPublicUrl for anything actually fetched — it also blocks
 * hostnames that *resolve* to private addresses.
 */
export function checkPublicUrl(raw: string): { url: URL } | { error: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { error: "That doesn't look like a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { error: "Only http(s) URLs are supported." };
  }
  if (isPrivateHost(url.hostname)) {
    return { error: "That URL points at a private or local address." };
  }
  return { url };
}

/**
 * Full (async) validation: structural check + DNS resolution, rejecting any host
 * that resolves to a private address. Returns the parsed URL or an error message.
 */
export async function assertPublicUrl(raw: string): Promise<{ url: URL } | { error: string }> {
  const structural = checkPublicUrl(raw);
  if ("error" in structural) return structural;
  const host = structural.url.hostname.replace(/^\[|\]$/g, "");
  let addrs: Array<{ address: string }>;
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    return { error: "Couldn't resolve that host." };
  }
  if (addrs.length === 0 || addrs.some((a) => isPrivateAddr(a.address))) {
    return { error: "That URL points at a private or local address." };
  }
  return { url: structural.url };
}

/**
 * fetch() a user-supplied URL with SSRF protection on every hop: each URL —
 * including redirect targets — is run through assertPublicUrl before it is
 * contacted, and redirects are followed manually up to `maxHops`. Throws
 * SsrfError if a hop is blocked or the redirect chain is too long; other fetch
 * failures propagate as their native error.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  maxHops = 5,
): Promise<Response> {
  let current = rawUrl;
  for (let hop = 0; hop <= maxHops; hop++) {
    const checked = await assertPublicUrl(current);
    if ("error" in checked) throw new SsrfError(checked.error);
    const res = await fetch(checked.url, { ...init, redirect: "manual" });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      // Drain the abandoned hop's body so undici releases its socket now
      // instead of holding it until GC.
      await res.body?.cancel().catch(() => {});
      current = new URL(location, checked.url).toString();
      continue;
    }
    return res;
  }
  throw new SsrfError("Too many redirects.");
}
