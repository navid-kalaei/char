// One-line preview of a chat's last message, for the "Jump back in" cards on
// Discover, and the derived title of a chat or studio session (its first
// message, the same way). Pure + dependency-free so it can be unit-tested
// without the DB.

/** How much of the message crosses the wire. The card clamps to one line in CSS;
 *  this only bounds the payload (a 4 000-word reply must not ship 24 times). */
export const SNIPPET_MAX_CHARS = 160;

// Roleplay replies are markdown-ish: *actions*, _emphasis_, ```code```. Strip
// the markers rather than the text so the snippet reads as prose at 11px.
const MARKDOWN_MARKERS = /[*_`~#>]/g;

/**
 * A single clean line from a message body: markdown markers stripped, all
 * whitespace collapsed, truncated on a word boundary with an ellipsis. Returns
 * "" for an empty/whitespace-only message so callers can drop the line entirely
 * rather than render an empty quote.
 */
export function messageSnippet(content: string | undefined, maxChars = SNIPPET_MAX_CHARS): string {
  const flat = (content ?? "").replace(MARKDOWN_MARKERS, "").replace(/\s+/g, " ").trim();
  if (flat.length <= maxChars) return flat;
  const cut = flat.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  // Only break on a word boundary when there is one worth breaking on —
  // a 160-char single token (a URL, say) is truncated mid-word instead.
  return `${(lastSpace > maxChars / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
