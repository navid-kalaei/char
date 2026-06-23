// SSRF guard for server-side fetches of USER-SUPPLIED URLs (Phase 4d import-by-URL).
//
// When char fetches a remote card URL itself (no longer via ST), a user could
// point it at internal infrastructure (cloud metadata, localhost services,
// private ranges). This blocks the obvious vectors: non-http(s) schemes and
// private/loopback/link-local literal IPs (+ a few private hostnames).
//
// Scope note: this is NOT full DNS-rebinding protection (a public hostname that
// resolves to a private IP would still pass here). Full protection requires
// resolve-then-pin-then-fetch; that's a hardening follow-up. Deliberately
// separate from the INFERENCE reverse-proxy path, which legitimately targets
// localhost/private model servers and must NOT be IP-blocked (see security-model).

const PRIVATE_V4 =
  /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.)/;

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, ""); // strip IPv6 brackets
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local")) {
    return true;
  }
  // IPv6 loopback / link-local / unique-local.
  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true;
  // IPv4-mapped metadata + private literals.
  if (PRIVATE_V4.test(h)) return true;
  return false;
}

/**
 * Validate a user-supplied URL is safe to fetch server-side. Returns the parsed
 * URL on success, or an error message on rejection.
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
