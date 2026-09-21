/**
 * A one-paragraph plain-text excerpt of a chat message, for surfaces that show
 * a story's opening line outside the transcript (the `/s` index card's blurb
 * fallback). PURE and client-safe: no markdown renderer, no DOM.
 *
 * Messages are markdown-ish (SillyTavern conventions: `*actions*`, "quoted
 * speech", the odd heading or list), so the excerpt strips the syntax rather
 * than rendering it — a card blurb is prose, and a stray `*` reads as a typo.
 * Cut on a word boundary with a real ellipsis, never mid-word.
 */

/** Default excerpt length in characters — roughly two card lines on desktop. */
export const EXCERPT_MAX_CHARS = 220;

const MARKDOWN_STRIP: [RegExp, string][] = [
  [/```[\s\S]*?```/g, " "], // fenced code
  [/!\[[^\]]*\]\([^)]*\)/g, " "], // images
  [/\[([^\]]+)\]\([^)]*\)/g, "$1"], // links → their text
  [/<[^>]+>/g, " "], // inline html (the renderer allows <q>)
  [/^\s{0,3}#{1,6}\s+/gm, ""], // headings
  [/^\s{0,3}>\s?/gm, ""], // blockquotes
  [/^\s*(?:[-*+]|\d+\.)\s+/gm, ""], // list markers
  [/(\*{1,3}|_{1,3}|~~|`)(.+?)\1/g, "$2"], // emphasis / strike / code spans
  [/[*_~`]/g, ""], // whatever emphasis was left unbalanced
];

export function plainExcerpt(markdown: string, max = EXCERPT_MAX_CHARS): string {
  let text = markdown;
  for (const [re, to] of MARKDOWN_STRIP) text = text.replace(re, to);
  text = text.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const atWord = cut.lastIndexOf(" ");
  // A single unbroken run longer than `max` still gets cut, just not on a space.
  return `${(atWord > max / 2 ? cut.slice(0, atWord) : cut.slice(0, max)).replace(/[\s,;:.!?…"'’”)]+$/u, "")}…`;
}
