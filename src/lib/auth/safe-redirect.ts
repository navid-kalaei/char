/**
 * Sanitize a post-login `next` redirect target. Only same-origin absolute paths
 * are allowed — anything else (a full URL, protocol-relative `//evil.com`, or a
 * missing value) falls back to "/". This closes the open-redirect hole that a
 * raw `?next=` param would otherwise open.
 */
export function safeNextPath(next: string | string[] | undefined): string {
  const value = Array.isArray(next) ? next[0] : next;
  if (!value) return "/";
  // Must be a root-relative path, and not protocol-relative ("//host").
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  return value;
}
