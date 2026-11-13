// The private-chat passphrase meter + minimum (private-encrypted-chats.md §9).
// The attack it defends against is OFFLINE GUESSING against a leaked record:
// the wrapped master key is a test for any guess, PBKDF2 only slows it down,
// and the first wave of guesses is "a word or two + a year + a symbol". So
// length alone earns nothing; structure does.
//
// Acceptable =
//   at least MIN_PASSPHRASE_LENGTH characters, AND
//   not "word-and-digits shaped" (≤ 2 words + any years + ≤ 6 other digits +
//     a few symbols — `Charlotte1987!`, `Summer2024Paris!`, `iloveyou2024!!`,
//     `Lantern1987Zebra2024`) however long, AND
//   not a known phrase (`correct horse battery staple`), AND
//   EITHER ≥ MIN_WORDS words (space/dash separated or camel-cased)
//     OR ≥ LONG_RANDOM_LENGTH characters, AND
//   an estimated strength of ACCEPTABLE_SCORE or more, where guessable tokens
//   (common passwords, names, places, months, seasons, keyboard walks, years
//   1900–2099) count as about one character each.
// Pure, no dependency: the passphrase page must not run third-party code.
//
// ponytail: a HEURISTIC, not an estimator. Its lists are short and English;
// it cannot tell a dictionary word from random letters, so it (a) over-rates
// four COMMON words ("blue house green tree" — a diceware-style guesser with
// a 10k list needs ~2^53 tries, not the 2^100 the meter implies) and (b)
// rejects a long unseparated letter blob even when random. The upgrade is
// zxcvbn-ts with its dictionaries, bundled FIRST-PARTY (self-hosted, lazy on
// the setup page only), behind this same signature.

export const MIN_PASSPHRASE_LENGTH = 12;
/** Words needed when the passphrase is a phrase. */
export const MIN_WORDS = 4;
/** Characters needed when it is not a phrase. */
export const LONG_RANDOM_LENGTH = 20;
/** Scores at or above this are accepted (given the structure rules above). */
export const ACCEPTABLE_SCORE = 3;

const SCORES = [0, 1, 2, 3, 4] as const;
export type PassphraseScore = (typeof SCORES)[number];

/** Bits needed for scores 1..4. */
const SCORE_BITS = [30, 45, 60, 80] as const;
/** A letter run shorter than this is noise, not a word. */
const MIN_WORD_LETTERS = 3;
/** "Word-and-digits shaped": at most this many words / digits / symbols. */
const SHAPED_MAX_WORDS = 2;
const SHAPED_MAX_DIGITS = 6;
const SHAPED_MAX_SYMBOLS = 4;

const CLASSES: readonly { re: RegExp; size: number }[] = [
  { re: /[a-z]/, size: 26 },
  { re: /[A-Z]/, size: 26 },
  { re: /[0-9]/, size: 10 },
  { re: /[ -/:-@[-`{-~]/, size: 33 }, // ASCII punctuation + space
  { re: /[^\x00-\x7f]/, size: 100 }, // anything non-ASCII, priced conservatively
];

/** Guessable tokens (lower-case, ≥ 4 chars), matched as substrings before and
 *  after undoing a few l33t swaps. Each counts as about one character. */
const GUESSABLE = [
  // commonest passwords + keyboard walks
  "password", "123456", "12345678", "1234567890", "qwerty", "qwertz", "azerty",
  "asdf", "zxcv", "1q2w3e", "1qaz", "qazwsx", "letmein", "iloveyou", "love",
  "admin", "welcome", "monkey", "dragon", "football", "baseball", "soccer",
  "abc123", "sunshine", "princess", "master", "shadow", "trustno1", "superman",
  "batman", "starwars", "whatever", "login", "hello", "freedom", "secret",
  "pokemon", "computer", "changeme", "default", "private",
  // months + seasons
  "january", "february", "march", "april", "june", "july", "august",
  "september", "october", "november", "december", "spring", "summer",
  "autumn", "winter",
  // common first names
  "charlotte", "charlie", "michael", "jessica", "jennifer", "ashley", "daniel",
  "matthew", "andrew", "joshua", "david", "james", "john", "robert", "william",
  "thomas", "sarah", "emily", "emma", "olivia", "sophia", "jordan", "taylor",
  "hunter", "killer", "chris", "alex", "anna", "maria",
  // places
  "paris", "london", "newyork", "tokyo", "berlin", "rome", "madrid", "sydney",
  "dubai", "chicago", "texas", "california", "florida", "canada", "america",
  "england",
];
const YEAR = /(19|20)\d\d/g;

/** Well-known passphrases (letters only, lower-case): famous examples and
 *  quotes are in every cracking list. */
const KNOWN_PHRASES = [
  "correcthorsebatterystaple", "thequickbrownfox", "tobeornottobe",
  "maytheforcebewithyou", "iamyourfather", "letitbe", "onceuponatime",
  "trustnoone", "opensesame", "helloworld",
];

const LEET: Readonly<Record<string, string>> = {
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s",
};

export function scorePassphrase(p: string): {
  score: PassphraseScore;
  acceptable: boolean;
  hint: string;
} {
  const chars = [...p];
  const lower = p.toLowerCase();
  const folded = [...lower].map((c) => LEET[c] ?? c).join("");
  const lettersOnly = folded.replace(/[^\p{L}]/gu, "");

  if (chars.length < MIN_PASSPHRASE_LENGTH) {
    return weak(chars.length === 0 ? 0 : 1, `Use at least ${MIN_PASSPHRASE_LENGTH} characters — four or more unrelated words works well.`);
  }
  if (/^(.+?)\1+$/su.test(lower)) return weak(0, "Avoid repeating the same characters or pattern.");
  if (KNOWN_PHRASES.some((k) => lettersOnly.includes(k))) {
    return weak(0, "That is a well-known phrase — guessers try it first.");
  }

  // Shape: words (letter runs, camelCase split), digits, symbols.
  const runs = p.split(/[^\p{L}]+/u).flatMap((r) => r.split(/(?<=\p{Ll})(?=\p{Lu})/u)).filter(Boolean);
  const words = runs.filter((r) => [...r].length >= MIN_WORD_LETTERS);
  const strayLetters = runs.length > words.length;
  const years = lower.match(YEAR) ?? [];
  // A year is a guessable unit, not four random digits.
  const digits = (p.match(/\d/g) ?? []).length - 4 * years.length;
  const symbols = chars.length - (p.match(/[\p{L}\d]/gu) ?? []).length;
  const shaped =
    words.length <= SHAPED_MAX_WORDS && !strayLetters && digits <= SHAPED_MAX_DIGITS && symbols <= SHAPED_MAX_SYMBOLS;

  // Effective length: a character one step from the previous one (aa, ab, 12)
  // adds nothing; a guessable token adds about one character.
  let effective = 0;
  let prev = Number.NaN;
  for (const c of lower) {
    const code = c.codePointAt(0) ?? 0;
    if (!(Math.abs(code - prev) <= 1)) effective++;
    prev = code;
  }
  const tokens = [
    ...GUESSABLE.filter((w) => lower.includes(w) || folded.includes(w)),
    ...years,
  ];
  for (const t of tokens) effective -= t.length - 1;
  effective = Math.max(effective, 0);

  const pool = CLASSES.filter((c) => c.re.test(p)).reduce((n, c) => n + c.size, 0);
  const bits = effective * Math.log2(pool);
  const score = toScore(SCORE_BITS.filter((b) => bits >= b).length);

  if (shaped) {
    return weak(1, "A word or two plus a number or symbol is among the first things guessed. Use four or more unrelated words.");
  }
  if (words.length < MIN_WORDS && chars.length < LONG_RANDOM_LENGTH) {
    return weak(Math.min(score, ACCEPTABLE_SCORE - 1), `Use ${MIN_WORDS} or more unrelated words, or ${LONG_RANDOM_LENGTH}+ characters.`);
  }
  if (score < ACCEPTABLE_SCORE) {
    return weak(
      score,
      tokens.length > 0
        ? "Avoid names, dates, places, common words and keyboard patterns."
        : effective < chars.length / 2
          ? "Avoid sequences like abc or 123."
          : "Add another word or two.",
    );
  }
  return { score, acceptable: true, hint: score >= 4 ? "Strong." : "Good — longer is stronger." };
}

function weak(score: number, hint: string): { score: PassphraseScore; acceptable: false; hint: string } {
  return { score: toScore(Math.min(score, ACCEPTABLE_SCORE - 1)), acceptable: false, hint };
}

function toScore(n: number): PassphraseScore {
  return SCORES[n] ?? 0;
}
