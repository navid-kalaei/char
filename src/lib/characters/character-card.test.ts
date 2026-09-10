import { describe, expect, it } from "vitest";
import { CharacterCardInputSchema } from "@/lib/characters/character-card";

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
