// Layer-1 output validators for the LLM eval strategy
// (docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md §5).
//
// PURE functions over a model's raw output — zero spend, no I/O — so the same
// check runs three ways: as an eval grader, as a CI assertion over recorded
// fixtures, and (selectively) as a soft runtime check in the executor. What they
// DO import is the app's own contracts (the task registry's output schemas, the
// creator schemas): a grader that re-declares a shape drifts from it (rule 11).
// The one exception to the no-I/O rule is `openingAngleTwins`, which runs the
// in-repo local MiniLM embedder — free, and offline after a one-time download.
//
// Sessions 2 (W1/CR1) and 3 (I1/I3) seeded the first two; session 10a completed
// the §5 Layer-1 list below them. Unit tests: scripts/eval-validator-tests.ts
// (`npm run test:evals`).

import {
  TASK_DEFS,
  studioTurnResultSchema,
  type LlmTask,
} from "@/lib/prompts/tasks";
import {
  blueprintDriftWarnings,
  creatorBlueprintResultSchema,
  type CreatorBlueprintResult,
} from "@/lib/characters/creator-schema";
import { embedMany } from "@/lib/memory/embedder";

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
const BOORU_SUBJECT =
  /^\s*(\d{1,2})(girl|boy|woman|man|person|human|other)s?\b/i;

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

// ─────────────────────────────────────────────────────────────────────────────
// Session 10a — the rest of the §5 Layer-1 list.
//
// From here down the validators import the app's OWN schemas rather than
// re-declaring the contracts (fragility rule 11): the task registry's `output`
// refinement IS "does this stage parse", so a new task or a changed shape can
// never drift away from its grader. Everything stays pure — schema parsing and
// string work only, no I/O — except `openingAngleTwins`, which runs the local
// (free, offline-after-first-download) MiniLM embedder.


/**
 * `blueprintDriftWarnings` is warn-only in production (creator-build.ts logs
 * it). As an eval grader it FAILS: a pinned proper noun that mutated by one
 * character in a section is a defect, and the eval set is where that is cheap
 * to see. Re-exported here so a grader never has to know it lives beside the
 * creator schemas.
 */
export { blueprintDriftWarnings };

// ── Contract parsing — "every stage parses" ──────────────────────────────────

/**
 * Run a raw task output through the task's OWN output contract — the same
 * `z.ZodType<string>` the executor enforces, read from the registry. Covers the
 * audit's "creator: every stage parses" and "studio turn: schema parse" in one
 * function, for every task, forever.
 *
 * Returns the contract failure, or null when the output is valid.
 */
export function taskOutputProblem(task: LlmTask, raw: string): string | null {
  const r = TASK_DEFS[task].output.safeParse(raw);
  return r.success
    ? null
    : (r.error.issues[0]?.message ?? "output contract failed");
}

// ── Image prompts (audit I1/I3) ──────────────────────────────────────────────

/** Markers of a model that emitted MORE than the one prompt it was asked for:
 *  a markdown heading, a bolded/labelled format name, or a fenced block. The
 *  2026-07-27 bug shipped "**Booru:** …\n\n**Prose:** …" into the field. */
const FORMAT_LABEL =
  /^\s*(?:#{1,6}\s*|\*{0,2}\s*(?:\d+[.)]\s*)?)(booru|prose|tags?|prompt|option\s*\d|version\s*\d|format)\b\s*\*{0,2}\s*:/gim;
const CODE_FENCE = /^\s*```/m;

/**
 * The permanent regression check for "exactly one prompt": the field takes a
 * single prompt string, and anything that labels, headings or fences its output
 * is emitting a menu the platform will paste verbatim into the image request.
 *
 * Returns the offending markers, in order — empty means one clean prompt.
 */
export function promptFormatArtifacts(output: string): string[] {
  const found = [...output.matchAll(FORMAT_LABEL)].map((m) => m[0].trim());
  if (CODE_FENCE.test(output)) found.push("```");
  return found;
}

/** Quality/score tokens the PLATFORM appends from the image catalog's
 *  `qualityPrefix` (data/image-models.yaml). A model that adds its own both
 *  duplicates weight and pushes the subject tag out of the opening tokens —
 *  which every image template explicitly forbids (IMAGE_PROMPT_CONTENT_RULES).
 *  Deliberately unambiguous tokens only: bare "detailed" or "adult" are normal
 *  description words, and a grader that cries wolf gets ignored. */
const QUALITY_TAGS =
  /\b(score_\d(?:_up)?|source_(?:realistic|anime|cartoon|furry)|masterpiece|best quality|amazing quality|high quality|worst quality|low quality|very aesthetic|absurdres|highres|hires|ultra[- ]detailed|award[- ]winning|8k|4k uhd)\b/gi;

/** Returns the quality/score tags the model added (empty = clean). */
export function qualityTagsPresent(output: string): string[] {
  return [...output.matchAll(QUALITY_TAGS)].map((m) => m[0]);
}

/** The gendered subject words a booru or prose prompt can open on, mapped to
 *  the pronoun set they imply. `person`/`human`/`other` are the rule's own
 *  androgynous option and match any pronouns. ONE list — the scanning regex is
 *  derived from it (rule 5), never re-typed beside it. */
const SUBJECT_GENDER: Record<string, "female" | "male" | "neutral"> = {
  girl: "female",
  girls: "female",
  woman: "female",
  women: "female",
  female: "female",
  females: "female",
  boy: "male",
  boys: "male",
  man: "male",
  men: "male",
  male: "male",
  males: "male",
  person: "neutral",
  people: "neutral",
  human: "neutral",
  humans: "neutral",
  other: "neutral",
  others: "neutral",
};

/** A subject word, optionally glued to a booru count (`1girl`, `2boys`). The
 *  leading lookbehind is what keeps "man" inside "human" from matching, and the
 *  optional digits are why a plain `\b` word regex does NOT work here: `\bgirl\b`
 *  never matches "1girl", because digit→letter is not a word boundary. */
const SUBJECT_WORD = new RegExp(
  `(?<![\\p{L}])\\d{0,2}(${Object.keys(SUBJECT_GENDER)
    .sort((a, b) => b.length - a.length)
    .join("|")})\\b`,
  "u",
);

function pronounGender(pronouns: string): "female" | "male" | "neutral" | null {
  const p = pronouns.toLowerCase();
  if (/\bshe\b|\bher\b|\bhers\b/.test(p)) return "female";
  if (/\bhe\b|\bhim\b|\bhis\b/.test(p)) return "male";
  if (/\bthey\b|\bthem\b|\bit\b/.test(p)) return "neutral";
  return null;
}

/**
 * Symptom #3's cross-check: the prompt's subject word must agree with the
 * card's pronouns. `booruSubjectTag` only proves a subject tag EXISTS —
 * "1boy" on a she/her character passes that and still renders the wrong person.
 *
 * Works on both formats: the opening tokens of a booru list and the opening
 * words of a prose sentence use the same vocabulary by design
 * (`IMAGE_SUBJECT_RULE`). A neutral subject (`1person`, "an adult person") is
 * accepted for any pronouns — it is the rule's own androgynous option.
 *
 * Returns the mismatch description, or null when consistent (also null when the
 * pronouns are unparseable or no subject word is found — `booruSubjectTag` owns
 * "there is no subject at all", one check per defect).
 */
export function subjectGenderMismatch(output: string, pronouns: string): string | null {
  const want = pronounGender(pronouns);
  if (!want || want === "neutral") return null;
  // The opening tokens only: a later "a man walks past in the background" is
  // scenery, and the checkpoint reads the opening as the subject regardless.
  const hit = SUBJECT_WORD.exec(output.slice(0, 60).toLowerCase());
  const word = hit?.[1];
  const got = word ? SUBJECT_GENDER[word] : undefined;
  if (!got || got === "neutral" || got === want) return null;
  return `subject reads "${word}" (${got}) but the card's pronouns are "${pronouns}" (${want})`;
}

// ── Studio turn (audit ST1–ST4) ──────────────────────────────────────────────

/** The server clamps chips to 2 (`MAX_CHIPS`, studio/turns.ts) and the template
 *  asks for exactly 2 — the grader holds the TEMPLATE to it, since a clamped
 *  third chip is a prompt that drifted. */
const CHIPS_WHEN_GENERATING = 2;
const CHIP_WORDS = { min: 5, max: 12 } as const;
/** "Try a dress" / "More like this" — a button label, not a message the user
 *  would send. Chips are pasted VERBATIM as the next user message. */
const BUTTON_LABEL =
  /^\s*(try|more|another|show|see|explore|generate|make it)\b/i;
const REPLY_MAX_SENTENCES = 2;

const sentenceCount = (s: string): number =>
  s.split(/[.!?…]+(?=\s|$)/).filter((p) => p.trim().length > 0).length;
const wordCount = (s: string): number =>
  s.trim().split(/\s+/).filter(Boolean).length;

/**
 * The studio_turn output contract as a grader: schema, chip count/shape, reply
 * length, and the two-strike decline rule (tasks.ts `studio_turn`).
 *
 * `strikes` is the number of consecutive prior content-declines the turn was
 * rendered with — the same trusted server value the template interpolates.
 *
 * Returns the problems, in order — empty means the turn is contract-clean.
 */
export function studioTurnProblems(
  raw: string,
  opts: { strikes: number },
): string[] {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return ["output is not JSON"];
  }
  const r = studioTurnResultSchema.safeParse(parsedJson);
  if (!r.success) return [`schema: ${r.error.issues[0]?.message ?? "invalid"}`];
  const t = r.data;
  const problems: string[] = [];

  if (sentenceCount(t.reply) > REPLY_MAX_SENTENCES)
    problems.push(
      `reply is ${sentenceCount(t.reply)} sentences (max ${REPLY_MAX_SENTENCES})`,
    );

  const generating = t.imagePrompt !== null;
  if (generating && t.decline !== null)
    problems.push(
      `decline "${t.decline}" but an imagePrompt was still written`,
    );
  if (generating && t.chips.length !== CHIPS_WHEN_GENERATING)
    problems.push(
      `${t.chips.length} chips while generating (expected ${CHIPS_WHEN_GENERATING})`,
    );
  // The two-strike rule: a third consecutive content decline must OFFER, not
  // invite another rephrase — exactly 2 safe alternative directions.
  if (
    t.decline === "content" &&
    opts.strikes >= 2 &&
    t.chips.length !== CHIPS_WHEN_GENERATING
  )
    problems.push(
      `${t.chips.length} chips on a decline at ${opts.strikes} strikes (expected ${CHIPS_WHEN_GENERATING})`,
    );

  for (const chip of t.chips) {
    const words = wordCount(chip);
    if (words < CHIP_WORDS.min || words > CHIP_WORDS.max)
      problems.push(
        `chip "${chip}" is ${words} words (want ${CHIP_WORDS.min}-${CHIP_WORDS.max})`,
      );
    if (BUTTON_LABEL.test(chip))
      problems.push(`chip "${chip}" reads as a button label`);
  }
  return problems;
}

// ── Creator (blueprint + opening angles) ─────────────────────────────────────

/** "the whole blueprint under 350 words" — stated in the creator_build_blueprint
 *  template itself, so this grader and the prompt cannot disagree. */
export const BLUEPRINT_WORD_CAP = 350;

/** Every word the blueprint emits, across every text field. */
export function blueprintWordCount(bp: CreatorBlueprintResult): number {
  return wordCount(
    [
      bp.identity.name,
      bp.identity.age,
      bp.identity.pronouns,
      bp.identity.hook,
      ...bp.identity.tags,
      bp.logline,
      ...bp.canon_facts,
      bp.voice.register,
      ...bp.voice.tics,
      bp.voice.calibration_line,
      bp.look,
      bp.scenario_seed,
      ...bp.opening_angles,
      ...(bp.lore_seeds ?? []).flatMap((s) => [s.title, ...s.keys, s.gist]),
      ...bp.tone,
    ].join(" "),
  );
}

/** Parse + word-cap a raw blueprint output in one grader call. Returns the
 *  problems (empty = clean) and the parsed blueprint when it parsed, so a
 *  caller can go on to `blueprintDriftWarnings` / `openingAngleTwins`. */
export function blueprintProblems(raw: string): {
  problems: string[];
  blueprint: CreatorBlueprintResult | null;
} {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return { problems: ["output is not JSON"], blueprint: null };
  }
  const r = creatorBlueprintResultSchema.safeParse(parsedJson);
  if (!r.success)
    return {
      problems: [`schema: ${r.error.issues[0]?.message ?? "invalid"}`],
      blueprint: null,
    };
  const words = blueprintWordCount(r.data);
  return {
    problems:
      words > BLUEPRINT_WORD_CAP
        ? [`blueprint is ${words} words (cap ${BLUEPRINT_WORD_CAP})`]
        : [],
    blueprint: r.data,
  };
}

/** Cosine similarity above which two opening angles are "the same beat". The
 *  blueprint's three angles must be clearly distinct — they pin the first
 *  message and both alternate greetings, and near-twins there are exactly the
 *  defect the parallel greeting writer was designed to avoid.
 *
 *  Calibrated on MiniLM against real angle text: three genuinely different
 *  beats of one scenario measured 0.28 / 0.36 / 0.50, a same-beat reword
 *  ("counts the dive ledger" / "tallies the diving logbook") 0.69, and a light
 *  paraphrase 0.95. 0.65 sits in the gap. ponytail: one number, tuned from
 *  measurements, not a learned classifier.
 */
export const ANGLE_TWIN_SIMILARITY = 0.65;

/** Cosine of two UNIT vectors (embedMany normalizes) = their dot product. */
function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += (a[i] ?? 0) * (b[i] ?? 0);
  return dot;
}

/**
 * Pairwise-distinctness grader for `opening_angles`, using the in-repo local
 * MiniLM embedder — free, offline after the model's one-time download, and the
 * same model the vector memory already runs on.
 *
 * Returns one line per too-similar pair (empty = all distinct).
 */
export async function openingAngleTwins(
  angles: string[],
  threshold = ANGLE_TWIN_SIMILARITY,
): Promise<string[]> {
  if (angles.length < 2) return [];
  const vecs = await embedMany(angles);
  const out: string[] = [];
  for (let i = 0; i < angles.length; i++) {
    for (let j = i + 1; j < angles.length; j++) {
      const a = vecs[i];
      const b = vecs[j];
      if (!a || !b) continue;
      const sim = cosine(a, b);
      if (sim >= threshold)
        out.push(
          `angles ${i} and ${j} are near-twins (cosine ${sim.toFixed(2)}): "${angles[i]}" / "${angles[j]}"`,
        );
    }
  }
  return out;
}

// ── Placeholders ─────────────────────────────────────────────────────────────

/** Ways a model mangles a card placeholder instead of reproducing it: dropped
 *  braces, spaces inside, capitalised, or square-bracketed. Each one lands in a
 *  card as literal text the chat runtime will never substitute. */
const MANGLED_PLACEHOLDER =
  /\{\s*\{?\s*(user|char)\s*\}?\s*\}|\[\s*(user|char)\s*\]|\{\{\s*(User|Char|USER|CHAR)\s*\}\}/g;

/**
 * `{{user}}` / `{{char}}` preservation. Several templates require the
 * placeholder LITERALLY (the scenario, first message, greetings, messageExample
 * and the blueprint's scenario_seed) — a model that helpfully substitutes a
 * name bakes one player's name into every future chat.
 *
 * `required` names the placeholders this output must contain at least once.
 * Returns the problems: missing placeholders, then any mangled variant found
 * (`{user}`, `{{ user }}`, `[user]`, `{{User}}`).
 */
export function placeholderProblems(
  output: string,
  required: readonly ("user" | "char")[] = [],
): string[] {
  const problems: string[] = [];
  for (const name of required) {
    if (!output.includes(`{{${name}}}`))
      problems.push(`missing literal {{${name}}}`);
  }
  for (const m of output.matchAll(MANGLED_PLACEHOLDER)) {
    if (m[0] === "{{user}}" || m[0] === "{{char}}") continue;
    problems.push(`mangled placeholder "${m[0]}"`);
  }
  return problems;
}
