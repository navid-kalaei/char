/**
 * Substitute the SillyTavern-style macros `{{char}}` and `{{user}}` in a
 * string. Safe to call on undefined/empty input.
 */
export function applyTemplating(
  text: string | null | undefined,
  charName: string,
  userName: string
): string {
  if (!text) return "";
  return text.replaceAll("{{char}}", charName).replaceAll("{{user}}", userName);
}

/**
 * The ways a model mangles a card placeholder instead of reproducing it:
 * dropped braces, spaces inside, capitalised, or square-bracketed. Each one
 * lands in a card as literal text that `applyTemplating` — an exact,
 * case-sensitive `replaceAll` — will never substitute, so it shows up verbatim
 * in the chat forever.
 *
 * This is the ONE declaration (fragility rule 3). `scripts/evals/validators.ts`
 * imports it to REPORT the problem offline; `normalizePlaceholders` below
 * REPAIRS it on the creator's card write path.
 */
// NOTE: this is a shared `/g` regex object. Only use it with `String.replace`
// or `matchAll`, which do not carry `lastIndex` across calls — a stateful
// `.test()` / `.exec()` on it would skip every other match for other callers.
export const MANGLED_PLACEHOLDER =
  /\{\s*\{?\s*(user|char)\s*\}?\s*\}|\[\s*(user|char)\s*\]|\{\{\s*(User|Char|USER|CHAR)\s*\}\}/g;

/**
 * Rewrite every mangled variant to its canonical `{{user}}` / `{{char}}` form.
 *
 * Deliberately does NOT touch a bare word "User" or "Char" with no brackets at
 * all: in prose that is ambiguous (a sentence can legitimately contain the
 * word), and a wrong rewrite would corrupt the card rather than repair it.
 */
export function normalizePlaceholders(text: string): string {
  return text.replace(MANGLED_PLACEHOLDER, (match) => {
    const name = /char/i.test(match) ? "char" : "user";
    return `{{${name}}}`;
  });
}
