// Layer-1 output validators for the LLM eval strategy
// (docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md §5).
//
// PURE functions over a model's raw output — zero spend, no imports, no I/O — so
// the same check runs three ways: as an eval grader, as a CI assertion over
// recorded fixtures, and (selectively) as a soft runtime check in the executor.
//
// This file carries the validators the shipped audit sessions needed (session 2
// W1/CR1, session 3 I1/I3); the rest of the §5 Layer-1 list (studio-turn
// contract, creator blueprint limits, placeholder preservation) belongs to
// session 10a and lands here beside them.

/** A quote mark that OPENS speech: nothing or an opener to its left, a word
 *  character to its right. `'You` matches; the apostrophe in `You're` does not
 *  (letter on the left), and neither does `girls'` (space on the right). */
const OPENS = /(?<![\p{L}\p{N}])['‘](?=[\p{L}\p{N}])/gu;
/** A quote mark that CLOSES speech: a word character or sentence punctuation to
 *  its left, nothing or a separator to its right. `cleared.'` and `walk?'` match;
 *  `You're` does not. `girls'` does — which is why a close only counts when an
 *  open is already pending on the same line. */
const CLOSES = /(?<=[\p{L}\p{N}.,!?;:…])['’](?![\p{L}\p{N}])/gu;

/**
 * The permanent regression check for symptom #1: dialogue written in
 * `'single quotes'` instead of the `"double quotes"` the chat runtime demands
 * (`DEFAULT_SYSTEM_PROMPT`, `buildStyleGuard`) and every dialogue-producing
 * generation prompt now specifies (`QUOTE_RULE` in src/lib/prompts/tasks.ts).
 *
 * Returns the offending single-quoted spans, in order — empty means the output
 * passes. Method: drop correctly double-quoted spans (whatever they contain is
 * already compliant, including legitimately nested `'no'`), then pair
 * open-position marks with close-position marks WITHIN ONE LINE. Position, not
 * span content, is what separates a quote from an apostrophe — matching a
 * `'…'` span outright misses the common real case
 * (`'You're not drowned. That's the bar cleared.'` — glm-5.2, live 2026-08-26),
 * whose internal apostrophes break any naive span match.
 *
 * English apostrophes are safe by construction: word-internal (`don't`) is
 * neither an open nor a close, and a trailing possessive (`the girls' room`) is
 * a close with no pending open, so it is ignored.
 *
 * Known ceiling: scare quotes ('fine') read as dialogue and are flagged, and a
 * line that opens a quote and later carries an unrelated possessive pairs them.
 * That is the safe direction for a grader — a flagged span is reviewed, a missed
 * one is a shipped card. ponytail: two regexes and a per-line scan, not a
 * parser; upgrade only if the false-positive rate on real fixtures hurts.
 */
export function singleQuotedDialogue(output: string): string[] {
  const spans: string[] = [];
  for (const rawLine of output.split("\n")) {
    // Strip correctly double-quoted spans (straight and typographic) first.
    const line = rawLine.replace(/"[^"]*"/g, " ").replace(/“[^”]*”/g, " ");
    const opens = new Set([...line.matchAll(OPENS)].map((m) => m.index));
    const closes = new Set([...line.matchAll(CLOSES)].map((m) => m.index));
    let openAt: number | null = null;
    for (let i = 0; i < line.length; i++) {
      if (openAt !== null && closes.has(i)) {
        const inner = line.slice(openAt + 1, i);
        if (inner.length >= 2) spans.push(inner);
        openAt = null;
      } else if (openAt === null && opens.has(i)) {
        openAt = i;
      }
    }
  }
  return spans;
}

/** The leading subject tag a booru checkpoint keys on: an explicit count glued
 *  to a subject noun, at the very start of the prompt. `1girl`, `2boys`,
 *  `1person` and `1other` all count; a prompt opening on `masterpiece,` or on
 *  `red-haired hacker` does not. */
const BOORU_SUBJECT = /^\s*(\d{1,2})(girl|boy|woman|man|person|human|other)s?\b/i;

/**
 * The permanent regression check for symptom #3 (audit I1/I3): a booru-format
 * image prompt that never states its subject. Booru checkpoints weight the
 * opening tokens far above the rest, so a prompt starting anywhere else lets
 * the checkpoint's own bias pick the subject's gender and age — which is how a
 * she/her character came back rendered as a man.
 *
 * Returns the matched subject tag, or null when the prompt does not open with
 * one. Booru format ONLY — a prose-format model's output is a sentence and must
 * not be run through this.
 *
 * ponytail: shape only, no cross-check against the card's pronouns — that grader
 * needs the card beside the output, so it belongs to the eval runner (§5
 * layer 2), not to a pure function over one string.
 */
export function booruSubjectTag(output: string): string | null {
  return BOORU_SUBJECT.exec(output)?.[0].trim() ?? null;
}
