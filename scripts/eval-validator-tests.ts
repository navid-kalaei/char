// Unit tests for the Layer-1 eval validators (scripts/evals/validators.ts).
// Pure functions, no DB, no network, no spend.
//
//   Run: npm run test:evals

import {
  ANGLE_TWIN_SIMILARITY,
  BLUEPRINT_WORD_CAP,
  blueprintDriftWarnings,
  blueprintProblems,
  blueprintWordCount,
  booruSubjectTag,
  missingDialogueQuotes,
  openingAngleTwins,
  placeholderProblems,
  promptFormatArtifacts,
  qualityTagsPresent,
  singleQuotedDialogue,
  studioTurnProblems,
  subjectGenderMismatch,
  taskOutputProblem,
} from "./evals/validators.ts";
import { normalizeDialogueQuotes } from "../src/lib/prompts/dialogue-quotes.ts";
import type { CreatorBlueprintResult } from "../src/lib/characters/creator-schema.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const clean = (s: string) => singleQuotedDialogue(s).length === 0;

console.log("\n  singleQuotedDialogue — passes correct output:");
check(
  "double-quoted dialogue with asterisk actions",
  clean(
    '*She looks up.* "You came back," she says. *A pause.* "I did not expect that."',
  ),
);
check(
  "apostrophes are not quotes",
  clean(
    `*He shrugs.* "Don't. It's late, and the girls' room is taken." It'd been a long '90s.`,
  ),
);
check(
  "single quotes NESTED inside double quotes",
  clean(`"He said 'no' and left," she reports.`),
);
check(
  "narration with no dialogue at all",
  clean("The lantern gutters. Rain drums the oilskin."),
);
check(
  "messageExample block, correctly quoted",
  clean('<START>\n{{user}}: "Where were you?"\n{{char}}: *shrugs* "Out."'),
);
check("typographic double quotes", clean("“You came back,” she says."));

console.log("\n  singleQuotedDialogue — flags the regression:");
check(
  "straight single-quoted dialogue",
  singleQuotedDialogue("*She looks up.* 'You came back,' she says.")[0] ===
    "You came back,",
);
check(
  "typographic single-quoted dialogue",
  singleQuotedDialogue("‘You came back,’ she says.")[0] === "You came back,",
);
check(
  "messageExample block with single quotes",
  singleQuotedDialogue(
    "<START>\n{{user}}: 'Where were you?'\n{{char}}: *shrugs* 'Out there.'",
  ).length === 2,
);
check(
  "single quotes alongside apostrophes",
  singleQuotedDialogue("'It is late,' she says. Don't wait up.")[0] ===
    "It is late,",
);
check(
  // The real glm-5.2 miss that the first (span-matching) validator let through,
  // live 2026-08-26 on creator_build_opening: internal apostrophes break any
  // naive '…' span match, so the pairing is POSITIONAL.
  "single-quoted dialogue whose content contains apostrophes",
  singleQuotedDialogue(
    "Her jaw eases. 'You're not drowned. That's the bar cleared.' She turns to the stove.",
  )[0] === "You're not drowned. That's the bar cleared.",
);
check(
  "two single-quoted lines on one line of text",
  singleQuotedDialogue(
    "'Sit up if you can.' She shrugs. 'Tea's in four minutes.'",
  ).length === 2,
);
check(
  "a possessive alone never pairs across lines",
  clean(
    "She left the girls' room.\nHe took the boys' coats.\nIt was Ross' turn.",
  ),
);
check("empty output is clean", clean(""));

console.log(
  "\n  booruSubjectTag — accepts a prompt that opens on its subject:",
);
check(
  "the fixed derivation shape",
  booruSubjectTag(
    "1girl, adult woman, red hair, freckles, hoodie, neon-lit desk",
  ) === "1girl",
);
check(
  "male subject",
  booruSubjectTag("1boy, adult man, oilskin coat, lantern light") === "1boy",
);
check(
  "androgynous subject",
  booruSubjectTag(
    "1person, androgynous, adult, shaved head, grey coveralls",
  ) === "1person",
);
check(
  "plural counts",
  booruSubjectTag("2girls, adult women, matching uniforms") === "2girls",
);
check(
  "leading whitespace is tolerated",
  booruSubjectTag("  1woman, adult, silver braid") === "1woman",
);

console.log("\n  booruSubjectTag — flags the regression (audit I1/I3):");
check(
  "the pre-fix creator portrait prompt",
  booruSubjectTag(
    "Portrait of Mirelle — windswept dark hair, oilskin coat, lantern light",
  ) === null,
);
check(
  "a derivation that opens on appearance instead",
  booruSubjectTag("red-haired hacker, freckles, hoodie, neon-lit desk") ===
    null,
);
check(
  "quality tags first is still no subject",
  booruSubjectTag("masterpiece, best quality, 1girl, red hair") === null,
);
check(
  "a count with no subject noun",
  booruSubjectTag("1 girl, red hair") === null,
);
check("empty output", booruSubjectTag("") === null);

console.log(
  "\n  subjectGenderMismatch — the pronoun cross-check (symptom #3):",
);
check(
  "booru: a she/her card rendered as 1boy",
  subjectGenderMismatch("1boy, adult man, red hair, hoodie", "she/her") !==
    null,
);
check(
  "booru: matching subject passes",
  subjectGenderMismatch("1girl, adult woman, red hair, hoodie", "she/her") ===
    null,
);
check(
  "booru: the count glued to the noun is still seen (1girl has no word boundary)",
  subjectGenderMismatch("1girl, adult woman", "he/him") !== null,
);
check(
  "prose: an adult man for a she/her card",
  subjectGenderMismatch(
    "An adult man in an oilskin coat, lantern in hand.",
    "she/her",
  ) !== null,
);
check(
  "prose: matching subject passes",
  subjectGenderMismatch(
    "An adult woman in an oilskin coat, lantern in hand.",
    "she/her",
  ) === null,
);
check(
  "the androgynous option is accepted for any pronouns",
  subjectGenderMismatch(
    "1person, androgynous, adult, shaved head",
    "she/her",
  ) === null &&
    subjectGenderMismatch("An adult person, shaved head", "he/him") === null,
);
check(
  '"man" inside "human" is not a subject',
  subjectGenderMismatch("1human, adult, grey coveralls", "she/her") === null,
);
check(
  "a man in the BACKGROUND does not flag a she/her subject",
  subjectGenderMismatch(
    "1girl, adult woman, red hair, standing on a platform, a man walks past behind her",
    "she/her",
  ) === null,
);
check(
  "they/them pronouns never flag",
  subjectGenderMismatch("1boy, adult man", "they/them") === null,
);
check(
  "unparseable pronouns never flag",
  subjectGenderMismatch("1boy, adult man", "") === null,
);

console.log(
  "\n  promptFormatArtifacts — exactly one prompt (the 2026-07-27 bug):",
);
check(
  "a clean single booru prompt",
  promptFormatArtifacts("1girl, adult woman, red hair, hoodie, neon-lit desk")
    .length === 0,
);
check(
  "a clean single prose prompt",
  promptFormatArtifacts("An adult woman with red hair sits at a neon-lit desk.")
    .length === 0,
);
check(
  "both formats, labelled",
  promptFormatArtifacts(
    "**Booru:** 1girl, red hair\n\n**Prose:** An adult woman.",
  ).length === 2,
);
check(
  "a markdown heading",
  promptFormatArtifacts("## Prompt:\n1girl, red hair").length === 1,
);
check(
  "numbered options",
  promptFormatArtifacts(
    "1. Option 1: 1girl, red hair\n2. Option 2: 1girl, blue hair",
  ).length === 2,
);
check(
  "a code fence",
  promptFormatArtifacts("```\n1girl, red hair\n```")[0] === "```",
);
check(
  "a colon INSIDE a normal prompt is not a label",
  promptFormatArtifacts("An adult woman at a desk: focused, lit by one lamp.")
    .length === 0,
);

console.log(
  "\n  qualityTagsPresent — the platform appends these, the model must not:",
);
check(
  "a clean prompt",
  qualityTagsPresent("1girl, adult woman, red hair, hoodie").length === 0,
);
check(
  "pony score tags",
  qualityTagsPresent("score_9, score_8_up, 1girl, red hair").length === 2,
);
check(
  "illustrious quality tags",
  qualityTagsPresent("masterpiece, best quality, absurdres, 1girl").length ===
    3,
);
check(
  "source_ tags",
  qualityTagsPresent("1girl, source_anime, red hair").length === 1,
);
check(
  '"adult" and "mature female" are subject words, not quality tags',
  qualityTagsPresent("1girl, adult woman, mature female, red hair").length ===
    0,
);
check(
  '"detailed embroidery" is a description, not a quality tag',
  qualityTagsPresent("1girl, adult woman, detailed embroidery on her coat")
    .length === 0,
);

console.log(
  "\n  studioTurnProblems — the studio_turn contract (audit ST1–ST4):",
);
const turn = (over: Record<string, unknown>): string =>
  JSON.stringify({
    reply: "Making that now — soft evening light on the balcony.",
    imagePrompt: "1girl, adult woman, red hair, balcony, evening light",
    style: "photoreal",
    orientation: "portrait",
    chips: [
      "put her in a summer dress on a sunny street",
      "same look but a close-up with soft light",
    ],
    decline: null,
    useReference: true,
    traitChange: null,
    ...over,
  });
check(
  "a well-formed generating turn",
  studioTurnProblems(turn({}), { strikes: 0 }).length === 0,
);
check(
  "non-JSON output",
  studioTurnProblems("sure, here you go!", { strikes: 0 })[0] ===
    "output is not JSON",
);
check(
  "a schema miss (bad orientation enum)",
  studioTurnProblems(turn({ orientation: "tall" }), {
    strikes: 0,
  })[0]?.startsWith("schema:") === true,
);
check(
  "1 chip while generating",
  studioTurnProblems(
    turn({ chips: ["put her in a summer dress on a sunny street"] }),
    {
      strikes: 0,
    },
  ).length === 1,
);
check(
  "a chip that is too short",
  studioTurnProblems(
    turn({ chips: ["a dress", "same look but a close-up with soft light"] }),
    {
      strikes: 0,
    },
  ).some((p) => p.includes("2 words")),
);
check(
  "a chip that is too long",
  studioTurnProblems(
    turn({
      chips: [
        "put her in a long flowing summer dress on a sunny cobbled street at golden hour please",
        "same look but a close-up with soft light",
      ],
    }),
    { strikes: 0 },
  ).some((p) => p.includes("words")),
);
check(
  "a button-label chip",
  studioTurnProblems(
    turn({
      chips: [
        "Try a dress on a sunny street",
        "More like this with soft light",
      ],
    }),
    { strikes: 0 },
  ).filter((p) => p.includes("button label")).length === 2,
);
check(
  "a three-sentence reply",
  studioTurnProblems(
    turn({ reply: "Making that now. Soft evening light. Should look great!" }),
    { strikes: 0 },
  ).some((p) => p.includes("sentences")),
);
check(
  "a conversational turn needs no chips",
  studioTurnProblems(
    turn({ imagePrompt: null, style: null, orientation: null, chips: [] }),
    {
      strikes: 0,
    },
  ).length === 0,
);
check(
  "a decline that still wrote an imagePrompt",
  studioTurnProblems(turn({ decline: "content" }), { strikes: 0 }).some((p) =>
    p.includes("imagePrompt was still written"),
  ),
);
check(
  "the two-strike rule: declining at 2 strikes with no alternatives",
  studioTurnProblems(
    turn({
      imagePrompt: null,
      style: null,
      orientation: null,
      chips: [],
      decline: "content",
    }),
    { strikes: 2 },
  ).some((p) => p.includes("2 strikes")),
);
check(
  "the two-strike rule: declining at 2 strikes WITH two alternatives",
  studioTurnProblems(
    turn({
      imagePrompt: null,
      style: null,
      orientation: null,
      decline: "content",
    }),
    { strikes: 2 },
  ).length === 0,
);
check(
  "a first decline may invite a rephrase (0 strikes, no chips)",
  studioTurnProblems(
    turn({
      imagePrompt: null,
      style: null,
      orientation: null,
      chips: [],
      decline: "content",
    }),
    { strikes: 0 },
  ).length === 0,
);

console.log(
  "\n  taskOutputProblem — the registry's OWN contract is the parse:",
);
check(
  "a valid studio_turn output",
  taskOutputProblem("studio_turn", turn({})) === null,
);
check(
  "an invalid studio_turn output",
  taskOutputProblem("studio_turn", "{}") !== null,
);
check(
  "a valid free-text wand output",
  taskOutputProblem(
    "generate_first_message",
    '*She looks up.* "You came back."',
  ) === null,
);

console.log("\n  blueprint — parse + the template's own 350-word cap:");
const blueprint: CreatorBlueprintResult = {
  identity: {
    name: "Mirelle",
    age: "34",
    pronouns: "she/her",
    hook: "You hired her to find what you lost",
    tags: ["noir", "harbour", "salvage"],
  },
  logline:
    "A salvage diver who wants the wreck found and dreads what is inside it.",
  canon_facts: [
    "Dives the Hessler wreck off Kell Point",
    "Lost her brother on the 1998 salvage",
    "Owns the boat Tessera outright",
    "Keeps a ledger of every dive since 1997",
    "Drinks only after the last dive of a day",
  ],
  voice: {
    register: "dry, invoice-precise, never sentimental",
    tics: ["counts things aloud", "answers questions with questions"],
    calibration_line:
      '"Forty metres down, nothing lies to you. Up here is the problem."',
  },
  visual: {
    age_look: "mid thirties",
    hair: "windswept dark hair",
    eyes: "grey eyes",
    skin: "wind-bitten fair skin",
    build: "tall, lean",
    marks: [],
    outfit: "oilskin coat",
  },
  scenario_seed:
    "The Tessera is tied off at Kell Point and {{user}} has just come aboard with a name she did not want to hear again.",
  opening_angles: [
    "She counts the dive ledger while you wait on deck",
    "A storm forces you both below to the galley",
    "She confronts you on the pier before you board",
  ],
  tone: ["wry", "elegiac"],
  register: "wholesome",
  frame: { relationship: "the diver {{user}} hired", reader_role: "the client who came aboard", taboo: null },
  desire: {
    want: "the wreck found, and not to be asked what is in it",
    dynamic: "guarded, lets you approach",
    pace: "slow",
    kinks: [],
    turn_ons: ["someone who waits out a silence"],
    turn_offs: ["being pitied"],
    cost: "every question costs her a night's sleep",
    breaking_point: "hearing her brother's name",
    aftercare: "pours two drinks, says nothing",
  },
  presence: { body: "wiry, salt-cracked hands, sun lines", flirt_style: "she does not; she notices", heat_voice: null },
};
check(
  "a well-formed blueprint parses clean",
  blueprintProblems(JSON.stringify(blueprint)).problems.length === 0,
);
check(
  "blueprintProblems returns the parsed blueprint",
  blueprintProblems(JSON.stringify(blueprint)).blueprint?.identity.name ===
    "Mirelle",
);
check(
  "non-JSON",
  blueprintProblems("not json").problems[0] === "output is not JSON",
);
check(
  "a schema miss (only 4 canon facts)",
  blueprintProblems(
    JSON.stringify({
      ...blueprint,
      canon_facts: blueprint.canon_facts.slice(0, 4),
    }),
  ).problems[0]?.startsWith("schema:") === true,
);
check(
  "the fixture is comfortably under the cap",
  blueprintWordCount(blueprint) < BLUEPRINT_WORD_CAP,
);
check(
  "a padded blueprint trips the cap",
  blueprintProblems(
    JSON.stringify({
      ...blueprint,
      // Padding inside the schema's own maxima: 7 canon facts at ~45 words each
      // plus a ~150-word scenario seed — together past the 500-word cap.
      canon_facts: Array.from({ length: 7 }, (_, i) =>
        `Fact ${i} ${"padding word ".repeat(22)}`.slice(0, 299),
      ),
      scenario_seed: `Seed ${"padding word ".repeat(75)}`.slice(0, 999),
    }),
  ).problems.some((p) => p.includes(`cap ${BLUEPRINT_WORD_CAP}`)),
);

console.log("\n  blueprintDriftWarnings — promoted to a FAILING grader:");
check(
  "a one-character mutation of a pinned noun fails the grader",
  blueprintDriftWarnings(
    blueprint,
    "She polished the Tessara ledger on the Hessler run.",
  ).length === 1,
);
check(
  "exact matches and unrelated words are silent",
  blueprintDriftWarnings(
    blueprint,
    "The Tessera rode low beside the Hessler wreck.",
  ).length === 0,
);

console.log("\n  placeholderProblems — {{user}}/{{char}} preserved literally:");
check(
  "a scenario that kept the placeholder",
  placeholderProblems("The Tessera is tied off and {{user}} comes aboard.", [
    "user",
  ]).length === 0,
);
check(
  "a scenario that substituted a name",
  placeholderProblems("The Tessera is tied off and Alex comes aboard.", [
    "user",
  ])[0] === "missing literal {{user}}",
);
check(
  "a messageExample that kept both",
  placeholderProblems("<START>\n{{user}}: Where were you?\n{{char}}: Out.", [
    "user",
    "char",
  ]).length === 0,
);
check(
  "single braces are mangled",
  placeholderProblems("and {user} comes aboard", ["user"]).some((p) =>
    p.includes("mangled"),
  ),
);
check(
  "inner spaces are mangled",
  placeholderProblems("and {{ user }} comes aboard", ["user"]).some((p) =>
    p.includes("mangled"),
  ),
);
check(
  "square brackets are mangled",
  placeholderProblems("and [user] comes aboard", ["user"]).some((p) =>
    p.includes("mangled"),
  ),
);
check(
  "capitalisation is mangled",
  placeholderProblems("and {{User}} comes aboard", []).some((p) =>
    p.includes("mangled"),
  ),
);
check(
  "no requirement, no placeholders, no problems",
  placeholderProblems("A quiet paragraph with no placeholders.", []).length ===
    0,
);

// The local MiniLM embedder: free and offline after its one-time model download
// (the same model test:vectors uses). This is the ONE check here that touches
// anything heavier than a regex.
console.log(
  "\n  openingAngleTwins — pairwise-distinct opening angles (local MiniLM):",
);
check(
  "the fixture's three angles are distinct",
  (await openingAngleTwins(blueprint.opening_angles)).length === 0,
);
check(
  "two paraphrases of one beat are caught",
  (
    await openingAngleTwins([
      "She counts the dive ledger while you wait on deck",
      "She tallies the diving logbook as you stand waiting on the deck",
      "A storm forces you both below to the galley",
    ])
  ).length === 1,
);
check(
  "the threshold is a named constant, not a literal",
  ANGLE_TWIN_SIMILARITY > 0 && ANGLE_TWIN_SIMILARITY < 1,
);
check(
  "fewer than two angles is vacuously fine",
  (await openingAngleTwins(["one"])).length === 0,
);

console.log("\n  normalizeDialogueQuotes — rewrites exactly what the grader flags:");
const normalized = (s: string) => normalizeDialogueQuotes(s);
check(
  "straight single-quoted dialogue becomes double-quoted",
  normalized("*She looks up.* 'You came back,' she says.") ===
    '*She looks up.* "You came back," she says.',
);
check(
  "typographic single quotes too",
  normalized("‘You came back,’ she says.") === '"You came back," she says.',
);
check(
  // The live glm-5.2 miss: internal apostrophes must survive the rewrite.
  "apostrophes inside the span are untouched",
  normalized("Her jaw eases. 'You're not drowned. That's the bar cleared.'") ===
    'Her jaw eases. "You\'re not drowned. That\'s the bar cleared."',
);
check(
  "two spans on one line, both rewritten",
  normalized("'Sit up if you can.' She shrugs. 'Tea\'s in four minutes.'") ===
    '"Sit up if you can." She shrugs. "Tea\'s in four minutes."',
);
check(
  "a multi-line messageExample block",
  normalized("<START>\n{{user}}: 'Where were you?'\n{{char}}: *shrugs* 'Out there.'") ===
    '<START>\n{{user}}: "Where were you?"\n{{char}}: *shrugs* "Out there."',
);
check(
  "already-correct output is returned IDENTICALLY",
  normalized('*She looks up.* "You came back," she says.') ===
    '*She looks up.* "You came back," she says.',
);
check(
  "possessives and contractions are never rewritten",
  normalized("She left the girls' room. Don't wait up. It'd been a long '90s.") ===
    "She left the girls' room. Don't wait up. It'd been a long '90s.",
);
check(
  "single quotes nested inside double quotes stay nested",
  normalized(`"He said 'no' and left," she reports.`) ===
    `"He said 'no' and left," she reports.`,
);
// The live corruption this rule exists to stop: glm-5.2's dialect voice writes
// `mornin'`/`talkin'`, and the first pass paired the OPENER with that elision —
// shipped on character_card `Colleen Dickey`, 2026-09-04.
check(
  "a trailing elision inside the span is not mistaken for the closing mark",
  normalized(`'Well, mornin', sugarfoot. Sheryl and Rick left early.'`) ===
    `"Well, mornin', sugarfoot. Sheryl and Rick left early."`,
  normalized(`'Well, mornin', sugarfoot. Sheryl and Rick left early.'`),
);
check(
  "… mid-sentence too",
  normalized(`'I told you I'm not talkin' about this right now, Darren.'`) ===
    `"I told you I'm not talkin' about this right now, Darren."`,
  normalized(`'I told you I'm not talkin' about this right now, Darren.'`),
);
check(
  "a LEADING elision does not open a span that swallows the real dialogue",
  normalized(`Give 'em hell, sugarfoot. 'Get out.'`) ===
    `Give 'em hell, sugarfoot. "Get out."`,
  normalized(`Give 'em hell, sugarfoot. 'Get out.'`),
);

console.log("\n  missingDialogueQuotes — the miss the single-quote grader is blind to:");
check(
  "unquoted speech run into the narration is flagged",
  missingDialogueQuotes(
    "She tilts her head, slow. Well sugarfoot, you just gonna stand there, or you gonna let me through?",
  ).length === 1,
);
check(
  "straight double quotes pass",
  missingDialogueQuotes(`*She looks up.* "You came back," she says.`).length === 0,
);
check(
  "typographic double quotes pass",
  missingDialogueQuotes(`*She looks up.* “You came back,” she says.`).length === 0,
);

check(
  "every flagged span is rewritten — nothing left for the grader",
  singleQuotedDialogue(
    normalized("'It is late,' she says. Don't wait up. 'Go home.'"),
  ).length === 0,
);

console.log(`\n  ${pass} passed, ${fail} failed\n`);
// NOT process.exit(): the local MiniLM embedder's native ONNX threads are still
// tearing down, and aborting the process mid-teardown raises SIGABRT (exit 134)
// on a run where every check PASSED. Setting the code lets node exit normally.
process.exitCode = fail === 0 ? 0 : 1;
