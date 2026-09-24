import { describe, expect, it } from "vitest";
import { LLM_TASKS, TASK_DEFS, type LlmTask } from "@/lib/prompts/tasks";

// Repin → re-measure drift guard (margin-integrity-plan.md §4 P7 / price-drift.md
// G4 residual).
//
// A FLAT price is derived from ONE dated measurement run against ONE pinned
// model; nothing at run time re-derives it, so repinning a task's model
// silently invalidates the measurement and the price keeps billing the old
// number against the new cost. Realized margin (P1) catches that eventually,
// but only after it bleeds. Dealt suggestions were flat until B13 moved them to
// cost-plus (2026-09-17); the character build followed on 2026-09-23. No task
// bills a flat price today — what a repin now invalidates is the build's
// QUOTE (`CREATOR_BUILD_COST_MICRO`, the measured median the "~$X" estimate
// and the hold are sized from) and each task's outputTokenCap/reserve.
//
// So: a committed snapshot of task → pinned model. Changing a pin fails here,
// with the runbook and the constant to look at. UNBLOCKING IT IS DELIBERATE —
// re-measure, then update the snapshot in the same commit (that is the record
// that the measurement was redone).
//
// Scope, honestly: this guards the CODE-SHIPPED seed pin. A model can also be
// repinned at /admin/prompts without a deploy, which no committed test can see;
// that door has its own instruction to re-measure (the constants' doc comments).

/** The committed pins. Update ONLY together with a re-measure — see above. */
const PINNED: Record<LlmTask, string> = {
  enhance_description: "char-flash",
  generate_personality: "char-flash",
  generate_scenario: "char-flash",
  generate_dialogue_examples: "char-flash",
  generate_first_message: "char-flash",
  generate_alternate_greeting: "char-flash",
  image_prompt_from_character: "char-flash",
  image_prompt_from_persona: "char-flash",
  image_prompt_from_scene: "char-flash",
  image_screen: "char-screen",
  publish_screen: "char-screen",
  card_screen: "char-screen",
  creator_build_identity: "char-concept",
  creator_build_description: "char-concept",
  creator_build_personality: "char-concept",
  creator_build_story: "char-concept",
  creator_build_lore: "char-concept",
  creator_build_voice: "char-concept",
  creator_build_blueprint: "char-concept",
  creator_build_profile: "char-concept",
  creator_build_opening: "char-concept",
  creator_build_greetings: "char-concept",
  creator_build_dialogue: "char-concept",
  creator_build_lore_entries: "char-concept",
  // ST3 (audit §2.7, session 7): repinned char-prime → char-concept. Metered per
  // token, so no flat price moved; the reserve DID (the hold rises ~64 % on
  // glm's output price — owner-accepted 2026-08-27) and the studio free-first-turn
  // grant derives itself from that same quote.
  studio_turn: "char-concept",
  studio_opener: "char-flash",
  creator_suggestion: "char-concept",
};

/** Which hand-measured QUOTE a task's measurement backs — the number that goes
 *  stale when its model moves. A task absent here has nothing measured against
 *  its model: its charge is cost-plus and only its output cap/reserve is worth
 *  a look. */
const MEASURED_QUOTE_BY_TASK: Partial<Record<LlmTask, string>> = {
  creator_build_identity: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_description: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_personality: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_story: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_lore: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_voice: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_blueprint: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_profile: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_opening: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_greetings: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_dialogue: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_lore_entries: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
  // The build's measured cost includes one image screen, so repinning the screen
  // moves CREATOR_BUILD_COST_MICRO too even though no user pays per screen.
  image_screen: "CREATOR_BUILD_COST_MICRO (src/lib/characters/creator-schema.ts)",
};

function repinMessage(task: LlmTask, was: string, now: string): string {
  const quote = MEASURED_QUOTE_BY_TASK[task];
  return [
    `Task "${task}" was repinned: ${was} → ${now}.`,
    quote
      ? `That INVALIDATES a quote measured against ${was}: ${quote} (the charge is cost-plus and follows the model; the "~$X" estimate and the hold sized from it do not).`
      : `This task is metered per token, so its price follows the model — but re-check its outputTokenCap and reasoning reserve against ${now}.`,
    `Re-measure the way docs/operations/image-model-pricing.md §"Re-measure runbook" prescribes (one real non-fake run, provider-reported cost, sell = 2× measured), update the constant, then update PINNED in this file IN THE SAME COMMIT.`,
    `If you are only renaming/reorganising and the measured cost genuinely cannot have moved, say so in the commit message and update PINNED.`,
  ].join("\n");
}

describe("task → pinned model drift guard (plan P7)", () => {
  it("every task's pinned model matches the committed snapshot", () => {
    for (const task of LLM_TASKS) {
      const now = TASK_DEFS[task].model;
      const was = PINNED[task];
      expect(now, repinMessage(task, was, now)).toBe(was);
    }
  });

  it("the snapshot covers exactly the registry — no task added without a pin", () => {
    // A NEW task with no snapshot entry would otherwise sail past the loop above
    // (`PINNED[task]` is undefined and the loop compares undefined to undefined
    // for nothing). Adding a task is also a moment to ask what it costs.
    expect(Object.keys(PINNED).sort()).toEqual([...LLM_TASKS].sort());
  });

  it("every pinned model is one of the catalog ids the example template ships", () => {
    // A pin to an id no environment carries fails LOUD at run time (503
    // prompt_unavailable) — cheap to catch here instead. Kept as a small closed
    // list on purpose: the real catalog is per-environment and not importable.
    expect([...new Set(Object.values(PINNED))].sort()).toEqual(["char-concept", "char-flash", "char-screen"]);
  });
});

// Task→model binding flags (task→model→route program, 2026-08-16). The flags are
// SECURITY POLICY, not preference: `byok` decides whether runTask may skip the
// wallet, `userSelectable` whether a user binding is read at all. A committed
// snapshot makes any flag change a visible diff here — the same drift discipline
// as PINNED above — and the invariants below encode the rules that must hold for
// ANY future task ("generation may be BYOK; judgment never").
const BINDING: Record<LlmTask, "byok" | "managed-choice" | "pinned"> = {
  enhance_description: "byok",
  generate_personality: "byok",
  generate_scenario: "byok",
  generate_dialogue_examples: "byok",
  generate_first_message: "byok",
  generate_alternate_greeting: "byok",
  image_prompt_from_character: "byok",
  image_prompt_from_persona: "byok",
  image_prompt_from_scene: "byok",
  // Flat-priced platform pipeline: user picks among the priced model map, but the
  // deal always runs on OUR credentials (BYOK would zero-bill a platform flow).
  creator_suggestion: "managed-choice",
  // Judgment is never user-chosen; builds/studio are server-orchestrated flows.
  image_screen: "pinned",
  publish_screen: "pinned",
  card_screen: "pinned",
  studio_turn: "pinned",
  studio_opener: "pinned",
  creator_build_identity: "pinned",
  creator_build_description: "pinned",
  creator_build_personality: "pinned",
  creator_build_story: "pinned",
  creator_build_lore: "pinned",
  creator_build_voice: "pinned",
  creator_build_blueprint: "pinned",
  creator_build_profile: "pinned",
  creator_build_opening: "pinned",
  creator_build_greetings: "pinned",
  creator_build_dialogue: "pinned",
  creator_build_lore_entries: "pinned",
};

// The outage chains (audit W2, 2026-08-27). Empty on every wand task was the
// finding: char-prime's backend has a SOLE host, so one aion outage took out the
// whole wand family and the studio at once. Snapshotted for the same reason as
// PINNED — a chain silently emptied again is exactly the regression W2 describes,
// and nothing else in the suite would notice.
const FALLBACKS: Record<LlmTask, string[]> = {
  enhance_description: ["char-concept"],
  generate_personality: ["char-concept"],
  generate_scenario: ["char-concept"],
  generate_dialogue_examples: ["char-concept"],
  generate_first_message: ["char-concept"],
  generate_alternate_greeting: ["char-concept"],
  image_prompt_from_character: ["char-concept"],
  image_prompt_from_persona: ["char-concept"],
  image_prompt_from_scene: ["char-concept"],
  studio_turn: ["char-flash"],
  // char-flash, NOT char-prime: no aion-labs model backs character generation
  // (owner 2026-09-07). aion-2.0 scored 0/8 on the real blueprint — every sample
  // lost on the same `tone` field — while char-flash scored 8/8 at a tenth of
  // the cost. The bench table lives beside the chains in tasks.ts.
  creator_build_identity: ["char-flash"],
  creator_build_description: ["char-flash"],
  creator_build_personality: ["char-flash"],
  creator_build_story: ["char-flash"],
  creator_build_lore: ["char-flash"],
  creator_build_voice: ["char-flash"],
  // Three shots: attempt 3 used to repeat attempt 2's model (see tasks.ts).
  creator_build_blueprint: ["char-flash", "char-deep-0813"],
  creator_build_profile: ["char-flash"],
  creator_build_opening: ["char-flash"],
  creator_build_greetings: ["char-flash"],
  creator_build_dialogue: ["char-flash"],
  creator_build_lore_entries: ["char-flash"],
  // Deliberately chainless: the screens fail CLOSED, so a second opinion from a
  // model whose verdict was never graded is not an improvement (audit §2.9).
  image_screen: [],
  publish_screen: [],
  card_screen: [],
  // Platform-paid one-liners; a failed one costs the user nothing.
  studio_opener: [],
  creator_suggestion: [],
};

describe("task fallback chains", () => {
  it("the snapshot covers exactly the registry", () => {
    expect(Object.keys(FALLBACKS).sort()).toEqual([...LLM_TASKS].sort());
  });

  it("every task's chain matches the committed snapshot", () => {
    for (const task of LLM_TASKS) {
      expect(
        TASK_DEFS[task].fallbackModels,
        `task "${task}" fallback chain changed — emptying one is what audit W2 was about; update FALLBACKS deliberately`,
      ).toEqual(FALLBACKS[task]);
    }
  });

  it("no task falls back to itself, and every chain member is a shipped id", () => {
    for (const task of LLM_TASKS) {
      const def = TASK_DEFS[task];
      expect(def.fallbackModels, `"${task}" lists its own pin as a fallback`).not.toContain(def.model);
      for (const id of def.fallbackModels) {
        expect(["char-concept", "char-screen", "char-deep-0813", "char-flash"], `"${task}" falls back to unknown id ${id}`).toContain(id);
      }
    }
  });
});

describe("task binding flags", () => {
  it("the snapshot covers exactly the registry", () => {
    expect(Object.keys(BINDING).sort()).toEqual([...LLM_TASKS].sort());
  });

  it("every task's flags match the committed snapshot", () => {
    for (const task of LLM_TASKS) {
      const def = TASK_DEFS[task];
      const expected = BINDING[task];
      const actual =
        def.byok === true ? "byok" : def.userSelectable === true ? "managed-choice" : "pinned";
      expect(actual, `task "${task}" binding flags changed — this is billing/policy surface; update BINDING deliberately`).toBe(expected);
    }
  });

  it("byok implies userSelectable and never internal (wallet-skip rule)", () => {
    for (const task of LLM_TASKS) {
      const def = TASK_DEFS[task];
      if (def.byok === true) {
        expect(def.userSelectable, `"${task}": byok without userSelectable is unreachable config`).toBe(true);
        expect(def.internal ?? false, `"${task}": an internal task must never be BYOK`).toBe(false);
      }
    }
  });

  it("screens are never user-bindable (generation may be BYOK; judgment never)", () => {
    for (const task of ["image_screen", "publish_screen", "card_screen"] as const) {
      const def = TASK_DEFS[task];
      expect(def.userSelectable ?? false, `"${task}" must not be user-selectable`).toBe(false);
      expect(def.byok ?? false, `"${task}" must not be BYOK`).toBe(false);
    }
  });
});

// Sampling knobs (audit F2/F3, 2026-08-27). `temperature` and `disableReasoning` are
// what a task's model call is actually made with — and for the FLAT-priced tasks they
// are inputs to the measurement the flat price was derived from (reasoning off is
// cheaper by a lot, and the multiplier that stretches the cap rides the same flag). A
// committed snapshot, same discipline as PINNED above: change one deliberately, in a
// commit that says why.
const SAMPLING: Record<LlmTask, [temperature: number, reasoningOff: boolean]> = {
  // Creative prose — warm.
  enhance_description: [0.8, false],
  generate_personality: [0.8, false],
  generate_scenario: [0.8, false],
  generate_dialogue_examples: [0.8, false],
  generate_first_message: [0.8, false],
  generate_alternate_greeting: [0.8, false],
  // Derivation, not invention: cooler, so the prompt tracks the card it is built from.
  image_prompt_from_character: [0.4, false],
  image_prompt_from_persona: [0.4, false],
  image_prompt_from_scene: [0.4, false],
  // Judgment is deterministic or it is not judgment.
  image_screen: [0, false],
  publish_screen: [0, false],
  card_screen: [0, false],
  // Schema-bound: reasoning off (measured faster/cheaper/more reliable on glm-5.2).
  // 0.6 < the 0.8 of the prose stages: one creative line inside a six-key contract.
  studio_turn: [0.6, true],
  creator_suggestion: [0.9, true],
  creator_build_identity: [0.8, true],
  creator_build_description: [0.8, true],
  creator_build_personality: [0.8, true],
  creator_build_story: [0.8, true],
  creator_build_lore: [0.8, true],
  creator_build_voice: [0.8, true],
  creator_build_blueprint: [0.8, true],
  creator_build_profile: [0.8, true],
  creator_build_opening: [0.8, true],
  creator_build_greetings: [0.8, true],
  creator_build_dialogue: [0.8, true],
  creator_build_lore_entries: [0.8, true],
  studio_opener: [0.8, false],
};

describe("task sampling knobs", () => {
  it("the snapshot covers exactly the registry", () => {
    expect(Object.keys(SAMPLING).sort()).toEqual([...LLM_TASKS].sort());
  });

  it("every task's temperature + reasoning knob match the committed snapshot", () => {
    for (const task of LLM_TASKS) {
      const def = TASK_DEFS[task];
      expect(
        [def.temperature, def.disableReasoning === true],
        `task "${task}" sampling changed — re-check the flat-price measurement for it (see FLAT_PRICE_BY_TASK) and update SAMPLING in the same commit`,
      ).toEqual(SAMPLING[task]);
    }
  });

  it("no task samples outside the sane band", () => {
    // 0–1. A task above 1 is a chat setting that leaked back in (the F2 bug).
    for (const task of LLM_TASKS) {
      const t = TASK_DEFS[task].temperature;
      expect(t, `"${task}" temperature ${t} is out of band`).toBeGreaterThanOrEqual(0);
      expect(t, `"${task}" temperature ${t} is out of band`).toBeLessThanOrEqual(1);
    }
  });
});
