import { describe, expect, it } from "vitest";
import { MARGIN_TARGET, MARGIN_WARN } from "@/lib/billing/margin-policy";
import { TASK_DEFS } from "@/lib/prompts/tasks";
import {
  CREATOR_BUILD_COST_MICRO,
  CREATOR_BUILD_ESTIMATE_MICRO,
  CREATOR_BUILD_HOLD_MICRO,
  buildHasWorkPending,
  buildSectionsSchema,
  creatorDealEstimate,
  creatorGreetingsResultSchema,
  creatorOpeningResultSchema,
  creatorIdentityResultSchema,
  GREETING_MARKERS,
  markedSections,
  OPENING_MARKERS,
  parseGreetingsText,
  parseOpeningText,
} from "@/lib/characters/creator-schema";

// The drift guard fragility rule 3 prescribes, for the build's hand-measured
// money constants that `catalog:reprice` CANNOT see. (Dealt suggestions left
// this guard on 2026-09-17, builds followed on 2026-09-23: both are cost-plus
// now, so the CHARGE tracks the provider by construction and what is left to
// guard is the quote — the estimate the button shows, and the hold that caps
// the settle.)
//
// The regression it exists to catch actually happened: the house margin was
// raised 2× → 3× on 2026-08-16 and every catalog was repriced, but these
// constants are hand-measured code, not catalog rows, so the tool walked past
// them. They shipped a full pass at the old multiple while their own doc
// comments claimed to follow the house rule. Nothing was red.

describe("the build's quote honours the house margin", () => {
  it("the estimate IS the measured median cost × MARGIN_TARGET — a derived number, never a typed one", () => {
    expect(CREATOR_BUILD_ESTIMATE_MICRO).toBe(Math.ceil(CREATOR_BUILD_COST_MICRO * MARGIN_TARGET));
  });

  it("the hold covers the estimate with room for an expensive build, and is not a typo", () => {
    // Below the estimate the cap would bind on the MEDIAN build, i.e. the
    // clamp would be the price. Above one warn band over 2× the estimate a
    // fat-fingered digit is a wallet gate nobody meant.
    expect(CREATOR_BUILD_HOLD_MICRO).toBeGreaterThanOrEqual(CREATOR_BUILD_ESTIMATE_MICRO);
    expect(CREATOR_BUILD_HOLD_MICRO).toBeLessThanOrEqual(CREATOR_BUILD_ESTIMATE_MICRO * (2 + MARGIN_WARN));
  });

  it("quotes the same figures it holds and charges against", () => {
    // `maxMicro` is what the Spark button renders as "est. ✦ X" and the ONLY
    // thing standing between the quote and the debit is this multiplication.
    const est = creatorDealEstimate(6, 10_110);
    expect(est.priceMicro).toBe(10_110);
    expect(est.maxMicro).toBe(10_110 * 6);
    expect(est.buildPriceMicro).toBe(CREATOR_BUILD_ESTIMATE_MICRO);
    expect(est.buildMaxMicro).toBe(CREATOR_BUILD_HOLD_MICRO);
  });
});

describe("finishedProse — the truncation guard", () => {
  // Our OWN dialogue convention closes on an `*action*` block, so a finished
  // greeting's last character is the italic marker. The guard read that as a
  // cut-off paragraph and burned a fallback call on a perfect greeting (live
  // 2026-09-07, creator_build_greetings 07:19:49).
  // Two paragraphs and a quoted line: the opener shape the template asks for,
  // so these cases isolate the truncation guard from the opener guard below.
  const greeting = (tail: string, body = `*She waits by the door, saying nothing at all.*\n\n"You came back," she says. `) =>
    creatorGreetingsResultSchema.safeParse({
      alternateGreetings: [`${body}${tail}`, `${body}${tail}`],
    }).success;

  it("accepts prose that closes an italic action block", () => {
    expect(greeting("I can't keep my hands steady when you do anymore.*")).toBe(true);
  });
  it("still accepts the ordinary endings", () => {
    for (const t of ["and she means it.", "you're back?", "stop!", "she trails off…", 'go to bed."']) {
      expect(greeting(t)).toBe(true);
    }
  });
  it("still rejects prose cut off mid-sentence", () => {
    expect(greeting("she reaches for the door and then")).toBe(false);
  });

  // 2026-10-01 (creator-build-together-host-2026-10-01.md): the shapes two
  // off-hosts shipped onto 21 of 24 cards, each of which `proseField` accepted.
  describe("the opener guard — quoted dialogue", () => {
    const opening = (firstMessage: string) =>
      creatorOpeningResultSchema.safeParse({ story: "She stayed at the light after it was decommissioned, and someone has to answer.", firstMessage }).success;

    it("rejects an opener cut before its first spoken line (flash closing the JSON string on `*`)", () => {
      expect(opening("*Click. Click. Click.* Nadia stops tapping the pen the second you settle into the chair across from her. Her eyes run over you once.*")).toBe(false);
    });
    it("rejects speech run into the narration with no marks (glm on an off-host)", () => {
      expect(opening("*The clipboard meets the table with a flat clap.* The paperwork's fine. I've heard enough talking. *She leans back in the chair and waits.*")).toBe(false);
    });
    it("accepts the single-quoted miss the card write repairs", () => {
      expect(opening("*The clipboard meets the table with a flat clap.*\n\n'The paperwork's fine. I've heard enough talking.'\n\n*She leans back in the chair and waits.*")).toBe(true);
    });
    it("accepts the shape the template asks for", () => {
      expect(opening("*The clipboard meets the table with a flat clap.*\n\n\"Strip from the waist down and show me what I'm working with.\"\n\n*She leans back in the chair and waits.*")).toBe(true);
      expect(opening("*The clipboard meets the table with a flat clap.*\n\n“Strip from the waist down and show me what I'm working with.”\n\n*She leans back.*")).toBe(true);
    });
    it("does NOT require paragraph breaks — the fallback writes one-paragraph greetings 10 times in 14, so that rule was an outage", () => {
      expect(opening("*The clipboard meets the table with a flat clap.* \"Strip from the waist down.\" *She leans back in the chair and waits.*")).toBe(true);
    });
    it("holds alternate greetings to the same bar", () => {
      expect(greeting("and she means it.", "*She waits by the door, saying nothing at all.* You came back, she says. ")).toBe(false);
      expect(greeting("and she means it.", `*She waits by the door.* "You came back," she says. `)).toBe(true);
    });
  });
});

// Audit C-L1: the identity stage's free-text age carries the card's 18+ floor,
// so a steered blueprint fails the stage instead of landing a minor-aged card.
describe("creatorIdentityResultSchema age floor", () => {
  const base = { name: "Maren Voss", pronouns: "she/her", hook: "she owes you", tags: ["coastal"] };
  it("keeps adult free-text ages", () => {
    for (const age of ["34", "late 20s", "ageless"]) {
      expect(creatorIdentityResultSchema.safeParse({ ...base, age }).success, age).toBe(true);
    }
  });
  it("refuses a minor", () => {
    for (const age of ["16", "seventeen"]) {
      expect(creatorIdentityResultSchema.safeParse({ ...base, age }).success, age).toBe(false);
    }
  });
});

describe("buildSectionsSchema — per-section readback (audit B7)", () => {
  const ok = { state: "done", at: 1 };

  it("drops ONE malformed section, keeps the rest, and marks the map unreadable", () => {
    const parsed = buildSectionsSchema.parse({ identity: ok, story: { state: "pending" }, voice: ok });
    expect(parsed).toEqual({ identity: ok, voice: ok, unreadable: true });
  });

  it("reads a clean map as-is, and ignores keys it doesn't know", () => {
    expect(buildSectionsSchema.parse({ identity: ok, someFutureSection: { x: 1 } })).toEqual({ identity: ok });
    expect(buildSectionsSchema.parse({})).toEqual({});
  });

  it("marks a non-object map unreadable rather than an empty build", () => {
    expect(buildSectionsSchema.parse("garbage")).toEqual({ unreadable: true });
    expect(buildSectionsSchema.parse(null)).toEqual({ unreadable: true });
  });

  it("keeps the marker across the server → wire → client re-parse", () => {
    const server = buildSectionsSchema.parse({ identity: ok, story: { state: "bogus", at: 1 } });
    const client = buildSectionsSchema.parse(JSON.parse(JSON.stringify(server)));
    expect(client).toEqual({ identity: ok, unreadable: true });
  });

  it("keeps a watcher watching an unreadable build", () => {
    expect(buildHasWorkPending({ unreadable: true }, "settled")).toBe(true);
  });
});

// 2026-10-04: the opener stages left JSON mode, because an opener is full of
// `"` and JSON ends a string on it — char-flash closed the string before the
// first spoken line, and the quote gate above then failed the section. These
// pin the wire format that replaced it (measurement: `markedSections`).
describe("the opener wire format — marker text, not JSON", () => {
  const STORY = "She stayed at the light after it was decommissioned, and someone has to answer.";
  const OPENER = `*The clipboard meets the table with a flat clap.*\n\n"Strip from the waist down," she says, "and don't make me ask twice."\n\n*She leans back in the chair and waits.*`;

  it("round-trips an opening whose firstMessage is full of double quotes", () => {
    const parsed = creatorOpeningResultSchema.safeParse(parseOpeningText(`=== STORY ===\n${STORY}\n\n=== FIRST MESSAGE ===\n${OPENER}\n`));
    expect(parsed.success && parsed.data).toEqual({ story: STORY, firstMessage: OPENER });
  });
  it("round-trips two greetings, in marker order", () => {
    const parsed = creatorGreetingsResultSchema.safeParse(parseGreetingsText(`=== GREETING 1 ===\n\n${OPENER}\n\n=== GREETING 2 ===\n\n${OPENER} *Again.*`));
    expect(parsed.success && parsed.data.alternateGreetings).toEqual([OPENER, `${OPENER} *Again.*`]);
  });
  it("tolerates the decorations a chat model puts on a heading", () => {
    expect(markedSections(`**=== Greeting 1 ===**\na\n## ==  GREETING  2 ==\nb`, GREETING_MARKERS)).toEqual(["a", "b"]);
  });
  it("names the missing field when the model stops after the first greeting (flash, 5 in 24 before the prompt said not to)", () => {
    const parsed = creatorGreetingsResultSchema.safeParse(parseGreetingsText(`=== GREETING 1 ===\n${OPENER}`));
    expect(parsed.success).toBe(false);
    expect(!parsed.success && parsed.error.issues[0]?.path).toEqual(["alternateGreetings", 1]);
  });
  it("returns null — not a half-object — for a reply with no markers and no JSON", () => {
    expect(parseOpeningText("I can't help with that.")).toBeNull();
    expect(parseGreetingsText(OPENER)).toBeNull();
  });
  // syncPrompts HOLDS a code template behind an admin-edited active row, so the
  // old JSON-asking prompt can meet this code. It must still build.
  it("still reads the JSON a held pre-marker prompt row asks for, fenced or not", () => {
    const json = JSON.stringify({ story: STORY, firstMessage: OPENER });
    expect(creatorOpeningResultSchema.safeParse(parseOpeningText(json)).success).toBe(true);
    expect(creatorOpeningResultSchema.safeParse(parseOpeningText("```json\n" + json + "\n```")).success).toBe(true);
    expect(creatorGreetingsResultSchema.safeParse(parseGreetingsText(JSON.stringify({ alternateGreetings: [OPENER, OPENER] }))).success).toBe(true);
  });
  it("splits only on the task's own markers, so a === rule in the prose stays prose", () => {
    const withRule = `${OPENER}\n=== LATER ===\n"Well?"`;
    expect(markedSections(`=== STORY ===\n${STORY}\n=== FIRST MESSAGE ===\n${withRule}`, OPENING_MARKERS)).toEqual([STORY, withRule]);
  });
  it("still rejects what the gates exist for: a cut-off or speechless opener", () => {
    const opening = (fm: string) => creatorOpeningResultSchema.safeParse(parseOpeningText(`=== STORY ===\n${STORY}\n=== FIRST MESSAGE ===\n${fm}`)).success;
    expect(opening(`*She waits by the door.* "You came back," she says, and then`)).toBe(false);
    expect(opening("*She waits by the door, saying nothing at all, for a very long time.*")).toBe(false);
  });

  // Rule 3: the template tells the model the SAME marker lines the parser
  // splits on, and the two tasks are wired to the text path, not json_schema.
  it("both templates ask for exactly the markers their parser reads, and no JSON", () => {
    for (const [task, markers] of [
      ["creator_build_opening", OPENING_MARKERS],
      ["creator_build_greetings", GREETING_MARKERS],
    ] as const) {
      const def = TASK_DEFS[task];
      // The lines the model is SHOWN, lifted from the template text itself and
      // fed to the parser — comparing against `markerLine` would only prove the
      // template agrees with its own helper, not with the regex that splits.
      const format = def.template.split("\n").find((l) => l.startsWith("Respond in PLAIN TEXT")) ?? "";
      const shown = [...format.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      expect(shown).toHaveLength(markers.length);
      const reply = shown.map((line, i) => `${line}\n${OPENER} *Part ${i}.*`).join("\n\n");
      expect(markedSections(reply, markers)).toEqual(markers.map((_, i) => `${OPENER} *Part ${i}.*`));
      expect(def.textParse?.(reply)).not.toBeNull();
      expect(def.template).not.toMatch(/JSON object|JSON now/);
      expect(def.textParse).toBeTypeOf("function");
      expect(def.structured).toBeUndefined();
    }
  });
  it("both openers are told the character must speak — the quote gate fails a silent one", () => {
    expect(TASK_DEFS.creator_build_opening.template).toContain("at least one line of spoken dialogue");
    expect(TASK_DEFS.creator_build_greetings.template).toContain("at least one line the character speaks aloud");
  });
  it("a task is never both structured and textParse (one request shape per task)", () => {
    for (const def of Object.values(TASK_DEFS)) expect(Boolean(def.structured) && Boolean(def.textParse)).toBe(false);
  });
});
