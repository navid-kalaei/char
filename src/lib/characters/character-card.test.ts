import { describe, expect, it } from "vitest";
import {
  CharacterCardInputSchema,
  DESIRE_LIST_MAX,
  DESIRE_PHRASE_MAX_CHARS,
  normalizeCharacterCard,
  normalizeCharacterDesire,
} from "@/lib/characters/character-card";

// Audit C-L1: `identity.age` is free text ("34", "late 20s", "ageless") but
// the 18+ floor is in CODE at the card boundary, not only in the creator's
// template. The same lexical floor guards the pinned visual's `age_look`.
describe("CharacterCardInputSchema identity.age adult floor", () => {
  const parse = (age?: string) => CharacterCardInputSchema.safeParse({ name: "X", identity: age === undefined ? {} : { age } });
  it("keeps adult and unstated ages", () => {
    for (const age of ["25", "34", "late 20s", "ageless", "1000 years", ""]) {
      expect(parse(age).success, age).toBe(true);
    }
    expect(parse(undefined).success).toBe(true);
    expect(CharacterCardInputSchema.safeParse({ name: "X" }).success).toBe(true);
  });
  it("refuses a minor, as digits or words", () => {
    for (const age of ["15", "fifteen", "17 years old", "teen", "age 12"]) {
      const r = parse(age);
      expect(r.success, age).toBe(false);
      if (!r.success) expect(r.error.issues[0]?.path.join(".")).toBe("identity.age");
    }
  });
});

// `data.extensions.desire` — the same "absent, not empty" rule as identity,
// and the same boundary: the editor's PUT, the creator's card PATCH and the
// built card's birth write all pass through this schema + normaliser.
describe("CharacterCardInputSchema desire (kinks / turn-ons / turn-offs)", () => {
  it("normalises: trims, de-duplicates case-insensitively, caps, drops an all-empty block", () => {
    expect(normalizeCharacterDesire(undefined)).toBeUndefined();
    expect(normalizeCharacterDesire({ kinks: [], turnOns: [" "], turnOffs: [""] })).toBeUndefined();
    expect(
      normalizeCharacterDesire({ kinks: [" confined spaces ", "Confined Spaces", "stranger sex"], turnOffs: ["cruelty"] }),
    ).toEqual({ kinks: ["confined spaces", "stranger sex"], turnOns: [], turnOffs: ["cruelty"] });
    const many = Array.from({ length: DESIRE_LIST_MAX + 5 }, (_, i) => `k${i}`);
    expect(normalizeCharacterDesire({ kinks: many })?.kinks).toHaveLength(DESIRE_LIST_MAX);
    // Non-string entries are ignored, never thrown on (stored JSONB is untrusted).
    expect(normalizeCharacterDesire({ kinks: [1, null, "ok"] as unknown as string[] })?.kinks).toEqual(["ok"]);
  });
  it("the schema refuses an over-long phrase and an over-long list", () => {
    const ok = CharacterCardInputSchema.safeParse({ name: "X", desire: { kinks: ["a"], turnOffs: ["b"] } });
    expect(ok.success).toBe(true);
    const longPhrase = CharacterCardInputSchema.safeParse({ name: "X", desire: { kinks: ["x".repeat(DESIRE_PHRASE_MAX_CHARS + 1)] } });
    expect(longPhrase.success).toBe(false);
    if (!longPhrase.success) expect(longPhrase.error.issues[0]?.path.join(".")).toBe("desire.kinks.0");
    const longList = CharacterCardInputSchema.safeParse({
      name: "X",
      desire: { turnOns: Array.from({ length: DESIRE_LIST_MAX + 1 }, () => "a") },
    });
    expect(longList.success).toBe(false);
  });
  it("normalizeCharacterCard carries it, and a card without one stays without one", () => {
    expect(normalizeCharacterCard({ name: "X" }).desire).toBeUndefined();
    expect(normalizeCharacterCard({ name: "X", desire: { turnOffs: ["being pitied"] } }).desire).toEqual({
      kinks: [],
      turnOns: [],
      turnOffs: ["being pitied"],
    });
  });
});
