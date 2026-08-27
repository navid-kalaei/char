// Unit tests for the Layer-1 eval validators (scripts/evals/validators.ts).
// Pure functions, no DB, no network, no spend.
//
//   Run: npm run test:evals

import { booruSubjectTag, singleQuotedDialogue } from "./evals/validators.ts";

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
  clean('*She looks up.* "You came back," she says. *A pause.* "I did not expect that."'),
);
check(
  "apostrophes are not quotes",
  clean(`*He shrugs.* "Don't. It's late, and the girls' room is taken." It'd been a long '90s.`),
);
check("single quotes NESTED inside double quotes", clean(`"He said 'no' and left," she reports.`));
check("narration with no dialogue at all", clean("The lantern gutters. Rain drums the oilskin."));
check(
  "messageExample block, correctly quoted",
  clean('<START>\n{{user}}: "Where were you?"\n{{char}}: *shrugs* "Out."'),
);
check("typographic double quotes", clean("“You came back,” she says."));

console.log("\n  singleQuotedDialogue — flags the regression:");
check(
  "straight single-quoted dialogue",
  singleQuotedDialogue("*She looks up.* 'You came back,' she says.")[0] === "You came back,",
);
check(
  "typographic single-quoted dialogue",
  singleQuotedDialogue("‘You came back,’ she says.")[0] === "You came back,",
);
check(
  "messageExample block with single quotes",
  singleQuotedDialogue("<START>\n{{user}}: 'Where were you?'\n{{char}}: *shrugs* 'Out there.'")
    .length === 2,
);
check(
  "single quotes alongside apostrophes",
  singleQuotedDialogue("'It is late,' she says. Don't wait up.")[0] === "It is late,",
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
  singleQuotedDialogue("'Sit up if you can.' She shrugs. 'Tea's in four minutes.'").length === 2,
);
check(
  "a possessive alone never pairs across lines",
  clean("She left the girls' room.\nHe took the boys' coats.\nIt was Ross' turn."),
);
check("empty output is clean", clean(""));

console.log("\n  booruSubjectTag — accepts a prompt that opens on its subject:");
check(
  "the fixed derivation shape",
  booruSubjectTag("1girl, adult woman, red hair, freckles, hoodie, neon-lit desk") === "1girl",
);
check("male subject", booruSubjectTag("1boy, adult man, oilskin coat, lantern light") === "1boy");
check(
  "androgynous subject",
  booruSubjectTag("1person, androgynous, adult, shaved head, grey coveralls") === "1person",
);
check("plural counts", booruSubjectTag("2girls, adult women, matching uniforms") === "2girls");
check("leading whitespace is tolerated", booruSubjectTag("  1woman, adult, silver braid") === "1woman");

console.log("\n  booruSubjectTag — flags the regression (audit I1/I3):");
check(
  "the pre-fix creator portrait prompt",
  booruSubjectTag("Portrait of Mirelle — windswept dark hair, oilskin coat, lantern light") === null,
);
check(
  "a derivation that opens on appearance instead",
  booruSubjectTag("red-haired hacker, freckles, hoodie, neon-lit desk") === null,
);
check(
  "quality tags first is still no subject",
  booruSubjectTag("masterpiece, best quality, 1girl, red hair") === null,
);
check("a count with no subject noun", booruSubjectTag("1 girl, red hair") === null);
check("empty output", booruSubjectTag("") === null);

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
