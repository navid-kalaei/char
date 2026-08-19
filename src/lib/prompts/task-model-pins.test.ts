import { describe, expect, it } from "vitest";
import { LLM_TASKS, TASK_DEFS, type LlmTask } from "@/lib/prompts/tasks";

// Repin → re-measure drift guard (margin-integrity-plan.md §4 P7 / price-drift.md
// G4 residual).
//
// `SUGGESTION_PRICE_MICRO` and `CREATOR_BUILD_PRICE_MICRO` are FLAT prices, each
// derived from ONE dated measurement run against ONE pinned model. They are not
// per-token quotes, so nothing at run time re-derives them: repinning a task's
// model silently invalidates the measurement and the price keeps billing the old
// number against the new cost. Realized margin (P1) catches that eventually, but
// only after it bleeds — and for these low-volume internal tasks the bleed is a
// rounding error that never crosses an alert threshold.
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
  enhance_description: "char-prime",
  generate_personality: "char-prime",
  generate_scenario: "char-prime",
  generate_dialogue_examples: "char-prime",
  generate_first_message: "char-prime",
  generate_alternate_greeting: "char-prime",
  image_prompt_from_character: "char-prime",
  image_prompt_from_persona: "char-prime",
  image_prompt_from_scene: "char-prime",
  image_screen: "char-screen",
  publish_screen: "char-screen",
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
  studio_turn: "char-prime",
  studio_opener: "char-prime",
  creator_suggestion: "char-concept",
};

/** Which flat price a task's measurement backs — the number that goes stale when
 *  its model moves. A task absent here is metered per token, so its price tracks
 *  the model automatically and only its output cap/reserve is worth a look. */
const FLAT_PRICE_BY_TASK: Partial<Record<LlmTask, string>> = {
  creator_suggestion: "SUGGESTION_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_identity: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_description: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_personality: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_story: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_lore: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_voice: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_blueprint: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_profile: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_opening: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_greetings: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_dialogue: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  creator_build_lore_entries: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
  // The build's measured cost includes one image screen, so repinning the screen
  // moves CREATOR_BUILD_PRICE_MICRO too even though no user pays per screen.
  image_screen: "CREATOR_BUILD_PRICE_MICRO (src/lib/characters/creator-schema.ts)",
};

function repinMessage(task: LlmTask, was: string, now: string): string {
  const flat = FLAT_PRICE_BY_TASK[task];
  return [
    `Task "${task}" was repinned: ${was} → ${now}.`,
    flat
      ? `That INVALIDATES a flat price measured against ${was}: ${flat}.`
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
    expect([...new Set(Object.values(PINNED))].sort()).toEqual(["char-concept", "char-prime", "char-screen"]);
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
    for (const task of ["image_screen", "publish_screen"] as const) {
      const def = TASK_DEFS[task];
      expect(def.userSelectable ?? false, `"${task}" must not be user-selectable`).toBe(false);
      expect(def.byok ?? false, `"${task}" must not be BYOK`).toBe(false);
    }
  });
});
