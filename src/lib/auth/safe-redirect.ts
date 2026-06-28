// Control chars (0x00–0x1f), space (0x20), and DEL (0x7f). Built via RegExp(...)
// with \u escapes so there are no literal control characters in the source.
const CONTROL_OR_SPACE = new RegExp("[\\u0000-\\u0020\\u007f]");

/**
 * Sanitize a post-login `next` redirect target. Only same-origin absolute paths
 * are allowed — anything else (a full URL, protocol-relative `//evil.com`, or a
 * missing value) falls back to "/". This closes the open-redirect hole that a
 * raw `?next=` param would otherwise open.
 */
export function safeNextPath(next: string | string[] | undefined): string {
  const value = Array.isArray(next) ? next[0] : next;
  if (!value) return "/";
  // Must be a root-relative path. Reject anything not starting with "/", and any
  // protocol-relative form: "//host" AND "/\host" / "/\/host" — browsers
  // normalize backslashes to forward slashes, so "/\evil.com" becomes
  // "//evil.com" (an off-site open redirect). The char after the leading "/"
  // must not be another slash or a backslash.
  if (!value.startsWith("/") || /^\/[\\/]/.test(value)) return "/";
  // Reject control chars / spaces a browser might strip to reach "//host"
  // (e.g. a tab in "/\t/evil.com" is dropped, collapsing it to "//evil.com").
  if (CONTROL_OR_SPACE.test(value)) return "/";
  return value;
}
