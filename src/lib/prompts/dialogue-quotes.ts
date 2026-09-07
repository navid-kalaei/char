// The `"double quotes"` dialogue convention, as a PURE function over model
// output — the deterministic half of what `QUOTE_RULE` (src/lib/prompts/tasks.ts)
// asks for in the prompt.
//
// Asking is not enough on ANY pin. The creator build runs on `char-concept`
// (glm-5.2), which ignores the rule in prose on the ACTIVE `creator_build_*`
// prompts (v2, rule present) — the same quoting blindness already documented for
// `creator_build_dialogue` at tasks.ts's NO-QUOTE_RULE comment. So the
// convention is ENFORCED on the way into the card, not asked for a fourth time.
//
// This comment used to add "`char-prime` (the wand tasks) obeys, which is why
// the fix looked shipped". MEASURED 2026-09-07 and it does not: over 3 real
// cards × 6 wand tasks, aion-2.0 produced 3 single-quoted outputs AND left 3 of
// 6 quoted-dialogue tasks with no quoted speech at all — the worst of the three
// models tried. It was never the reason the rule held; the enforcement below
// was. (The wands are pinned to char-flash since that measurement, which scored
// 0 violations in 18 — see the WAND_FALLBACK block in tasks.ts.) The lesson is
// the one this file already teaches: verify the pin, do not inherit the claim.
//
// It misses in TWO directions, measured on three real cards built live
// 2026-09-04 (`character_card` rows Colleen Dickey / Cora Saldívar / Cassandra
// Voss). Single-quoted dialogue is what `normalizeDialogueQuotes` rewrites.
// NO quotes at all — speech run into the narration, 2/3 `first_mes` — cannot be
// rewritten by any safe rule, so it is caught instead: `missingDialogueQuotes`
// is the eval-side detector, and the prompt names the marks at the point of the
// requirement (tasks.ts `creator_build_opening`).
//
// One span-finder, two costumes: `singleQuotedDialogue` reports (the eval
// grader, scripts/evals/validators.ts) and `normalizeDialogueQuotes` rewrites
// (the build's card write). Both must agree about what a dialogue quote is, so
// neither owns its own copy of the pairing rules — rule 3.
//
// Unit tests: scripts/eval-validator-tests.ts (`npm run test:evals`).

/** A quote mark that OPENS speech: nothing or an opener to its left, a word
 *  character to its right. `'You` matches; the apostrophe in `You're` does not
 *  (letter on the left), and neither does `girls'` (space on the right).
 *
 *  The trailing blocklist is the LEADING-elision guard: `'em`, `'bout`, `'til`
 *  are apostrophes standing in for dropped letters, not opening quotes, and the
 *  dialect register that writes them (`Give 'em hell, sugarfoot. 'Get out.'`)
 *  is exactly the one this module handles. Without it, `'em` opens a span that
 *  swallows the real dialogue after it. */
const OPENS = /(?<![\p{L}\p{N}])['‘](?=[\p{L}\p{N}])(?!(?:em|cause|bout|round|til|till|tis|twas|n)\b)/giu;
/** A quote mark that CLOSES speech: SENTENCE PUNCTUATION to its left, nothing or
 *  a separator to its right. `cleared.'` and `walk?'` match; `You're` does not.
 *
 *  The left side is punctuation and NOT a word character, because a word
 *  character there is the trailing elision every dialect voice writes —
 *  `mornin'`, `talkin'`, `havin'` — and a possessive (`girls'`). Treating those
 *  as closers is how the rewriter CORRUPTED a shipped card: glm-5.2 wrote
 *  `'Well, mornin', sugarfoot. … breakfast thing.'` and the first pass paired
 *  the opener with the apostrophe in `mornin'`, producing `"Well, mornin",
 *  sugarfoot … thing.'` (live, character_card `Colleen Dickey`, 2026-09-04).
 *  Real dialogue is punctuated before its closing mark; an elision is not.
 *
 *  The cost is recall: `'Get out'` (no terminal punctuation) is now missed and
 *  ships single-quoted. That is the right direction for a REWRITER — a missed
 *  span is ugly, a mangled one is broken text. */
const CLOSES = /(?<=\p{P})['’](?![\p{L}\p{N}])/gu;

/** A paired single-quoted span. `start`/`end` are the offsets of the two quote
 *  MARKS in the original string; `inner` is the text between them. */
interface QuoteSpan {
  start: number;
  end: number;
  inner: string;
}

/**
 * Every single-quoted dialogue span in `output`, in order, non-overlapping.
 *
 * Method: blank out correctly double-quoted spans (whatever they contain is
 * already compliant, including legitimately nested `'no'`) — length-preserving,
 * so offsets still index the original — then pair open-position marks with
 * close-position marks WITHIN ONE LINE. Position, not span content, is what
 * separates a quote from an apostrophe: matching a `'…'` span outright misses
 * the common real case (`'You're not drowned. That's the bar cleared.'` —
 * glm-5.2, live 2026-08-26), whose internal apostrophes break any naive match.
 *
 * English apostrophes are safe by construction: word-internal (`don't`) is
 * neither an open nor a close, and a trailing possessive (`the girls' room`) is
 * a close with no pending open, so it is ignored.
 *
 * Known ceiling: scare quotes ('fine.') read as dialogue — the worst case being
 * a scare quote promoted to double quotes, which is text that still reads.
 * ponytail: two regexes and a per-line scan, not a parser; upgrade only if the
 * false-positive rate on real fixtures hurts.
 */
function quoteSpans(output: string): QuoteSpan[] {
  const spans: QuoteSpan[] = [];
  let base = 0;
  for (const rawLine of output.split("\n")) {
    const blank = (m: string): string => " ".repeat(m.length);
    const line = rawLine.replace(/"[^"]*"/g, blank).replace(/“[^”]*”/g, blank);
    const opens = new Set([...line.matchAll(OPENS)].map((m) => m.index));
    const closes = new Set([...line.matchAll(CLOSES)].map((m) => m.index));
    let openAt: number | null = null;
    for (let i = 0; i < line.length; i++) {
      if (openAt !== null && closes.has(i)) {
        const inner = line.slice(openAt + 1, i);
        if (inner.length >= 2) spans.push({ start: base + openAt, end: base + i, inner });
        openAt = null;
      } else if (openAt === null && opens.has(i)) {
        openAt = i;
      }
    }
    base += rawLine.length + 1; // + the "\n" that split() removed
  }
  return spans;
}

/**
 * The permanent regression check for symptom #1: dialogue written in
 * `'single quotes'` instead of the `"double quotes"` the chat runtime demands
 * (`DEFAULT_SYSTEM_PROMPT`, `buildStyleGuard`). Returns the offending spans, in
 * order — empty means the output passes.
 */
export function singleQuotedDialogue(output: string): string[] {
  return quoteSpans(output).map((s) => s.inner);
}

/**
 * The same finding, applied: rewrite each single-quoted dialogue span's two
 * marks to `"`. Text with none is returned unchanged (identity), so this is safe
 * to run over a field that may be hand-written rather than generated.
 */
export function normalizeDialogueQuotes(output: string): string {
  const spans = quoteSpans(output);
  if (spans.length === 0) return output;
  let out = "";
  let at = 0;
  for (const s of spans) {
    out += `${output.slice(at, s.start)}"${output.slice(s.start + 1, s.end)}"`;
    at = s.end + 1;
  }
  return out + output.slice(at);
}

/**
 * The OTHER half of the miss: spoken lines with no quote marks at all, run
 * straight into the narration (`She tilts her head. Well sugarfoot, you just
 * gonna stand there?` — live glm-5.2, 2/3 `first_mes`). Nothing can add the
 * marks back safely, so this only REPORTS, for the tasks whose contract
 * promises quoted dialogue (`creator_build_opening`/`_greetings`, never
 * `_dialogue`, whose `{{char}}:` transcript is unquoted by design).
 *
 * The test is deliberately blunt — not one double-quoted span in the whole
 * field — because that is the actual failure; judging WHICH sentences are
 * speech needs a model, and this is a validator.
 */
export function missingDialogueQuotes(output: string): string[] {
  return /"[^"\n]+"|“[^”\n]+”/.test(output) ? [] : ["no quoted dialogue in the field"];
}
