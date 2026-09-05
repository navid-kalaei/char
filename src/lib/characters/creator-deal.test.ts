import { describe, expect, it } from "vitest";
import { ANGLES } from "./creator-deal";
import { conceptBlock, subjectTag } from "./creator-build";
import { creatorSuggestionConceptSchema } from "./creator-schema";
import { TASK_DEFS } from "@/lib/prompts/tasks";

/** The flaws audit (2026-09-04 §1) traced "step mom → stepDAD" to the deal's
 *  creative lenses, not to model randomness. These guards pin the fix in place:
 *  the lenses stay interior, and the template keeps the rule that says why. */
describe("the deal keeps the idea's locked frame", () => {
  // Each of these words named an angle that reassigned the character's identity
  // — the inversion angle produced the stepdad, the supporting-figure angle the
  // stepmother's sister, and the "generation older" angle the age drift.
  const IDENTITY_CHANGING = /inver|supporting figure|edge of that world|outsider|generation|antagonist/i;

  it("has no angle that changes who the character is", () => {
    const offenders = ANGLES.filter((a) => IDENTITY_CHANGING.test(a));
    expect(offenders).toEqual([]);
  });

  it("still deals a distinct lens to every card of a cap-8 hand", () => {
    // runCard indexes ANGLES by card position, so a short list silently makes
    // two cards of one hand share a lens.
    expect(ANGLES.length).toBeGreaterThanOrEqual(8);
    expect(new Set(ANGLES).size).toBe(ANGLES.length);
  });

  it("keeps the LOCKED/OPEN rule and the worked example in the template", () => {
    const t = TASK_DEFS.creator_suggestion.template;
    expect(t).toContain("LOCKED IS LOCKED");
    expect(t).toContain("a stepmother is not a stepfather");
    // The old wording made every card of a locked idea a "near-twin" of its
    // siblings, which is exactly the pressure that pushed the model off the seed.
    expect(t).not.toContain("the same role in the same setting");
    expect(t).toContain('"gender"');
    expect(t).toContain('"age"');
  });
});

describe("creatorSuggestionConceptSchema", () => {
  const base = { name: "Cassandra Voss", hook: "h", blurb: "b", tags: ["warm"] };

  it("refuses a card with no locked gender", () => {
    expect(creatorSuggestionConceptSchema.safeParse({ ...base, age: 41 }).success).toBe(false);
  });

  it("refuses a minor — the 18+ floor is not clamped", () => {
    const r = creatorSuggestionConceptSchema.safeParse({ ...base, gender: "female", age: 17 });
    expect(r.success).toBe(false);
  });

  it("coerces the age a model returns as a string", () => {
    const r = creatorSuggestionConceptSchema.safeParse({ ...base, gender: "female", age: "44" });
    expect(r.success && r.data.age).toBe(44);
  });

  it("refuses a gender outside the three the subject anchor maps", () => {
    const r = creatorSuggestionConceptSchema.safeParse({ ...base, gender: "woman", age: 30 });
    expect(r.success).toBe(false);
  });
});

describe("conceptBlock", () => {
  const row = { name: "Cassandra Voss", hook: "your father's new wife", blurb: "b", tags: ["warm"] };

  it("carries the locked gender and age to the blueprint", () => {
    const out = conceptBlock({ ...row, gender: "female", age: 41 });
    expect(out).toContain("female, 41");
  });

  // The fake-inference identity fixture parses line 1 back out with
  // `.split("\n")[0].split(" — ")`; anything added above the blurb breaks it.
  it("leaves line 1 as `Name — hook`", () => {
    const out = conceptBlock({ ...row, gender: "female", age: 41 });
    expect(out.split("\n")[0]).toBe("Cassandra Voss — your father's new wife");
  });

  it("renders a pre-0078 row exactly as it did before", () => {
    expect(conceptBlock(row)).toBe("Cassandra Voss — your father's new wife\nb\ntags: warm");
  });
});

describe("subjectTag maps every way a gender reaches it (§5.4)", () => {
  // Before the fix only she/he/they matched, so "female" and "her" fell through
  // to the genderless default — a WRONG-gender portrait, not a neutral one.
  it.each([
    ["she/her", "1girl, adult woman"],
    ["her", "1girl, adult woman"],
    ["female", "1girl, adult woman"],
    ["woman", "1girl, adult woman"],
    ["she/they", "1girl, adult woman"],
    ["he/him", "1boy, adult man"],
    ["male", "1boy, adult man"],
    ["they/them", "1person, androgynous, adult"],
    ["nonbinary", "1person, androgynous, adult"],
  ])("%s → %s", (input, expected) => {
    expect(subjectTag(input, "booru")).toBe(expected);
  });

  it("stays genderless rather than inventing one, and still says adult", () => {
    expect(subjectTag("", "booru")).toBe("1person, adult");
    expect(subjectTag("", "prose")).toBe("adult person");
  });
});
