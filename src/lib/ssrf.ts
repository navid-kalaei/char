// SSRF guard for server-side fetches of USER-SUPPLIED URLs: import-by-URL AND the
// BYOK base URLs (reverse proxy / custom endpoint / Azure resource) a user can type.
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
// BYOK base URLs go through the SAME checks (checkByokUrl / assertByokUrl), gated
// by `managed` at the inference seam: a catalog credential is operator-configured
// and may sit on a private host; a USER-typed URL may not. The old exemption
// ("inference legitimately targets localhost") was the single-user SillyTavern
// posture — on a hosted multi-user platform a user's reverse proxy pointed at
// 127.0.0.1:5432 is a full-read SSRF (the chat streams the reply back). Local
// development reaches Ollama/LM Studio through CHAR_ALLOW_PRIVATE_BYOK, which
// check:env refuses in staging/production.

import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { truthyEnv } from "@/lib/env-flags";

// RFC1918 + loopback + link-local + CGNAT, plus the reserved blocks a resolver can
// still hand back: 0/8, 192.0.0.0/24 (IETF protocol assignments), 198.18.0.0/15
// (benchmarking), 224/4 (multicast) and 240/4 (reserved + broadcast).
const PRIVATE_V4 =
  /^(0\.|10\.|127\.|169\.254\.|192\.168\.|192\.0\.0\.|198\.1[89]\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.|2(2[4-9]|[3-5]\d)\.)/;
// Tested against the WHATWG-normalized form (see isPrivateAddr): unspecified (::)
// and loopback (::1), link-local fe80::/10, ULA fc00::/7, multicast ff00::/8, and
// the three transition prefixes that EMBED an IPv4 address — 6to4 2002::/16,
// Teredo 2001:0::/32, NAT64 64:ff9b::/96 — any of which can smuggle 127.0.0.1.
const PRIVATE_V6 = /^(::1?$|fe[89ab]|f[cd]|ff|2002:|2001:(0:|:)|64:ff9b:)/;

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
    // WHATWG URL is the stdlib IPv6 normalizer (0:0:0:0:0:0:0:1 → ::1, zero-run
    // compression, lowercase), so each address has ONE textual form here and a
    // long-hand spelling can't slip past the prefix tests.
    const normalized = new URL(`http://[${h}]/`).hostname.slice(1, -1);
    return PRIVATE_V6.test(normalized);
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
  const parsed = parseHttpUrl(raw);
  if ("error" in parsed) return parsed;
  const { url } = parsed;
  if (isPrivateHost(url.hostname)) {
    return { error: "That URL points at a private or local address." };
  }
  return { url };
}

/** Scheme/shape gate only — what every URL check starts with. */
function parseHttpUrl(raw: string): { url: URL } | { error: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { error: "That doesn't look like a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { error: "Only http(s) URLs are supported." };
  }
  return { url };
}

/**
 * Dev-only escape hatch: let a BYOK base URL point at a private/loopback host
 * (Ollama, LM Studio, a local proxy). Read per call so a test can flip it;
 * `check:env` refuses the flag in any staging/production env file.
 */
export function privateByokAllowed(): boolean {
  return truthyEnv(process.env.CHAR_ALLOW_PRIVATE_BYOK);
}

/** Sync BYOK base-URL check: scheme always; private-host unless the dev flag is on. */
export function checkByokUrl(raw: string): { url: URL } | { error: string } {
  return privateByokAllowed() ? parseHttpUrl(raw) : checkPublicUrl(raw);
}

/** Async BYOK base-URL check (resolves DNS) — same flag semantics as checkByokUrl. */
export async function assertByokUrl(raw: string): Promise<{ url: URL } | { error: string }> {
  return privateByokAllowed() ? parseHttpUrl(raw) : assertPublicUrl(raw);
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
    return { error: "Couldn't find that host. Check the URL for typos." };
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
