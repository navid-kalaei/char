import { describe, expect, it } from "vitest";
import { LLM_TASKS, REGISTER_LEVELS, REGISTER_RULE, TASK_DEFS, type LlmTask } from "@/lib/prompts/tasks";
import { CREATOR_REGISTERS, creatorBlueprintResultSchema } from "@/lib/characters/creator-schema";
import { pinnedCanonBlock } from "@/lib/characters/creator-build";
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

describe("a non-human kind survives the three-value gender enum", () => {
  // The concept's `gender` is a CLOSED enum because it feeds subjectTag; it was
  // also the only field carrying "what are they", so "a futa" was dealt as
  // "female" and — the writers seeing ONLY the blueprint — was gone for good.
  it("the deal names the enum as an anchor, not a description", () => {
    const t = TASK_DEFS.creator_suggestion.template;
    expect(t).toContain("PRONOUN and image-anchor vocabulary");
    expect(t).toContain("WHAT KIND OF BEING THEY ARE");
  });

  it("the blueprint pins it verbatim, and the gender lock may not erase it", () => {
    const t = TASK_DEFS.creator_build_blueprint.template;
    expect(t).toContain('"form"');
    expect(t).toContain("visual.form");
    expect(t).toContain("non-baseline anatomy");
  });

  it("reaches the PROSE, not only the picture: the writers read presence.body", () => {
    // `visual` is introduced to the blueprint as "what every image renders
    // from", so a form parked only there is image-only — the expansion writers
    // are pointed at presence.body. Both halves have to name it.
    const bp = TASK_DEFS.creator_build_blueprint.template;
    expect(bp).toContain("SPELLS OUT");
    expect(bp).toContain('a form left only in \"visual\" reaches the pictures and never the prose');
    for (const t of ["creator_build_profile", "creator_build_opening", "creator_build_greetings", "creator_build_dialogue"] as const) {
      expect(TASK_DEFS[t].template, t).toContain('\"visual.form\"');
      expect(TASK_DEFS[t].template, t).toContain("canon for the PROSE as much as for the picture");
    }
  });

  it("survives a REROLL: the six legacy stage tasks carry the pinned block", () => {
    // Rerolls run the legacy per-section tasks, which are parented from the
    // idea + landed card and never see the blueprint — so without this block a
    // reroll re-infers the character and can re-infer the form away.
    for (const t of ["creator_build_identity", "creator_build_description", "creator_build_personality", "creator_build_story", "creator_build_lore", "creator_build_voice"] as const) {
      expect(TASK_DEFS[t].template, t).toContain("{{pinned}}");
      expect(TASK_DEFS[t].template, t).toContain("Pinned canon from this character's blueprint");
      expect(TASK_DEFS[t].template, t).toContain("NOT an ordinary human");
      expect(TASK_DEFS[t].untrusted, t).toContain("pinned");
      expect(TASK_DEFS[t].variables.safeParse({ idea: "i", concept: "c", identity: "x", description: "d", personality: "p", story: "s", pinned: "form: futanari" }).success, t).toBe(true);
    }
    // The blueprint task WRITES these fields — it must not be handed them.
    expect(TASK_DEFS.creator_build_blueprint.template).not.toContain("{{pinned}}");
  });

  it("pinnedCanonBlock carries form + body, and is empty without a blueprint", () => {
    const bp = creatorBlueprintResultSchema.parse({
      ...creatorBlueprintResultSchema.parse(CANNED_FAKE_OUTPUTS.creator_build_blueprint?.("")),
      register: "explicit",
      visual: { ...creatorBlueprintResultSchema.parse(CANNED_FAKE_OUTPUTS.creator_build_blueprint?.("")).visual, form: "futanari" },
      presence: { body: "tall, full-hipped, and has both", flirt_style: "sideways", heat_voice: "low" },
    });
    const out = pinnedCanonBlock(bp);
    expect(out).toContain("futanari");
    expect(out).toContain("has both");
    expect(out).toContain("explicit");
    expect(pinnedCanonBlock(null)).toBe("");
  });

  it("the blueprint schema round-trips a form and stays optional for humans", () => {
    const base = creatorBlueprintResultSchema.parse(CANNED_FAKE_OUTPUTS.creator_build_blueprint?.(""));
    const withForm = creatorBlueprintResultSchema.safeParse({
      ...base,
      visual: { ...base.visual, form: "futanari" },
    });
    expect(withForm.success && withForm.data.visual.form).toBe("futanari");
    expect(creatorBlueprintResultSchema.safeParse(base).success).toBe(true);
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
