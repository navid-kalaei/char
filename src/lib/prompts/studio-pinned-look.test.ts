import { describe, expect, it } from "vitest";
import { TASK_DEFS, studioTurnResultSchema } from "@/lib/prompts/tasks";

// Visual consistency (2026-09-06): the studio assistant writes the SCENE half of
// a prompt; the server prepends the pinned identity. This guards the contract
// the server relies on — the block, the two new keys, and the strict patch.

describe("studio_turn — pinned look contract", () => {
  const t = TASK_DEFS.studio_turn.template;
  it("carries the PINNED LOOK block and its variable", () => {
    expect(t).toContain("PINNED LOOK");
    expect(t).toContain("{{pinned_look}}");
    expect(t).toContain("must NOT open with the subject");
    expect(TASK_DEFS.studio_turn.untrusted).toContain("pinned_look");
  });
  it("documents useReference and traitChange as keys", () => {
    expect(t).toContain('"useReference"');
    expect(t).toContain('"traitChange"');
    expect(t).toContain("THIS studio session only");
  });
  it("the output contract requires both keys and rejects a hallucinated trait", () => {
    const base = { reply: "r", imagePrompt: "p", style: null, orientation: null, chips: [], decline: null };
    expect(studioTurnResultSchema.safeParse(base).success).toBe(false);
    expect(studioTurnResultSchema.safeParse({ ...base, useReference: true, traitChange: null }).success).toBe(true);
    expect(studioTurnResultSchema.safeParse({ ...base, useReference: false, traitChange: { hair: "silver hair" } }).success).toBe(true);
    expect(studioTurnResultSchema.safeParse({ ...base, useReference: true, traitChange: { gender: "male" } }).success).toBe(false);
  });
  it("offers `form` as a changeable trait — the sheet shows it, so it must be settable", () => {
    const base = { reply: "r", imagePrompt: "p", style: null, orientation: null, chips: [], decline: null };
    expect(t).toContain('"form"');
    expect(t).toContain("what KIND of being they are");
    expect(studioTurnResultSchema.safeParse({ ...base, useReference: false, traitChange: { form: "futanari" } }).success).toBe(true);
    // "" is how the user makes them an ordinary human again.
    expect(studioTurnResultSchema.safeParse({ ...base, useReference: false, traitChange: { form: "" } }).success).toBe(true);
  });
});
