import { describe, expect, it } from "vitest";
import { LLM_TASKS, REGISTER_LEVELS, REGISTER_RULE, TASK_DEFS, type LlmTask } from "@/lib/prompts/tasks";
import { CREATOR_REGISTERS, creatorBlueprintResultSchema } from "@/lib/characters/creator-schema";
import { CANNED_FAKE_OUTPUTS } from "@/lib/prompts/playground";

// Flaws audit 2026-09 §4: "always wants to have sex with him" built a stepmother
// who served breakfast, because not one creator prompt mentioned sexuality and
// the parallel writers see ONLY the blueprint. The register rule + the typed
// frame/desire/presence blocks are the fix; this file is the drift guard that
// fails when a creator template drops the rule or the blueprint drops a block.

const CREATOR_TASKS = LLM_TASKS.filter(
  (t): t is LlmTask => t === "creator_suggestion" || t.startsWith("creator_build_"),
);

describe("the content register reaches every creator template", () => {
  it("covers the deal, the blueprint, every expansion and every chained reroll twin", () => {
    expect(CREATOR_TASKS.length).toBeGreaterThanOrEqual(13);
    for (const t of CREATOR_TASKS) expect(TASK_DEFS[t].template, t).toContain(REGISTER_RULE);
  });

  it("the blueprint reads the register from the idea and pins every new block", () => {
    const t = TASK_DEFS.creator_build_blueprint.template;
    expect(t).toContain(REGISTER_LEVELS);
    for (const r of CREATOR_REGISTERS) expect(t).toContain(`"${r}"`);
    for (const key of ["register", "frame", "desire", "presence", "kinks", "turn_ons", "turn_offs", "heat_voice", "visual", "hair", "outfit"])
      expect(t).toContain(`"${key}"`);
    // The free-text look line is gone: images render from the visual block.
    expect(t).not.toContain('"look"');
    // The LOCKED/OPEN split is the pull-through mechanism, not a hope.
    expect(t).toContain("LOCKED");
    expect(t).toContain("VERBATIM");
  });

  it("every blueprint expansion writes at the pinned register", () => {
    for (const t of ["creator_build_profile", "creator_build_opening", "creator_build_greetings", "creator_build_dialogue", "creator_build_lore_entries"] as const)
      expect(TASK_DEFS[t].template, t).toContain(REGISTER_LEVELS);
  });

  it("the deal's pitch must carry the named want", () => {
    expect(TASK_DEFS.creator_suggestion.template).toContain("dropped a locked element");
  });
});

describe("the blueprint schema's register blocks", () => {
  const canned = CANNED_FAKE_OUTPUTS.creator_build_blueprint?.("");
  const base = creatorBlueprintResultSchema.parse(canned);

  it("the fake seam's wholesome blueprint parses (the pipeline's fake path stays green)", () => {
    expect(base.register).toBe("wholesome");
    expect(base.desire.kinks).toEqual([]);
    expect(base.presence.heat_voice).toBeNull();
  });

  it("an explicit blueprint carries kinks verbatim and a heat voice", () => {
    const r = creatorBlueprintResultSchema.safeParse({
      ...base,
      register: "explicit",
      frame: { relationship: "{{user}}'s stepmother", reader_role: "her stepson", taboo: "family-adjacent" },
      desire: { ...base.desire, kinks: ["stepmother and stepson", "teasing until he begs"] },
      presence: { ...base.presence, heat_voice: "low and amused, 'sweetheart' turning to his first name" },
    });
    expect(r.success).toBe(true);
  });

  it("rejects a register outside the closed set and a missing block", () => {
    expect(creatorBlueprintResultSchema.safeParse({ ...base, register: "spicy" }).success).toBe(false);
    const { desire: _d, ...noDesire } = base;
    expect(creatorBlueprintResultSchema.safeParse(noDesire).success).toBe(false);
  });

  it("a pre-rework stored blueprint (no blocks) no longer parses — the build re-derives it", () => {
    const { register: _r, frame: _f, desire: _d, presence: _p, ...legacy } = base;
    expect(creatorBlueprintResultSchema.safeParse(legacy).success).toBe(false);
  });
});
