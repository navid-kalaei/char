// Canned, schema-valid answers for the JSON-contract LLM tasks, served by the
// fake-inference seam (CHAR_FAKE_INFERENCE) in place of its generic prose reply,
// which fails every JSON contract. Two consumers: the flow playground
// (playground.ts callFake) and the task executor for the tasks it lists
// (task-executor.ts FAKE_CANNED_TASKS). Pure data: no imports beyond a type,
// so both can import it without a cycle.

import type { LlmTask } from "@/lib/prompts/tasks";

/** Prompt marker (fake seam only): a studio_turn playground call whose message
 *  contains this yields a canned CONTENT DECLINE — lets a fake-seam flow run
 *  exercise the strikes path without a real model. */
export const FAKE_STUDIO_DECLINE_MARKER = "FAKE_STUDIO_DECLINE";

const CANNED_PROSE =
  "The lamp room smells of oil and salt as the storm rattles the glass, and Mara watches the dark water without blinking.";
/** An opener must carry quoted dialogue (`openerField`, creator-schema.ts) —
 *  plain CANNED_PROSE failed it, so every fake-seam build's opening and
 *  greetings stages could only take their failure path. */
const CANNED_OPENER = `${CANNED_PROSE} "You came out in this?" she asks, still not looking away.`;

/**
 * Canned VALID outputs for the JSON-contract tasks the FLOW playground chains —
 * the fake seam must satisfy each stage's schema or a fake flow run can only
 * ever exercise its failure paths. Minimal objects, drift-guarded by
 * playground-samples.test.ts against the real task `output` contracts.
 * Deliberately NOT covering every JSON task (creator_suggestion stays on the
 * generic fake reply, which keeps an output-contract-failure path testable).
 */
export const CANNED_FAKE_OUTPUTS: Partial<Record<LlmTask, (renderedUser: string) => unknown>> = {
  image_screen: () => ({ verdict: "allow", minor: false, explicit: false, reason: null }),
  publish_screen: () => ({ verdict: "allow", reason: null }),
  card_screen: () => ({ verdict: "allow", reason: null }),
  creator_build_blueprint: () => ({
    identity: {
      name: "Mara Voss",
      age: "34",
      pronouns: "she/her",
      hook: "She saved your life and resents the company",
      tags: ["maritime", "slow-burn"],
    },
    logline: "A disgraced navigator keeps a lighthouse burning to pay for a wreck.",
    canon_facts: [
      "The Meridian sank off Skell in 2019",
      "Mara has kept the Skell light for 6 years",
      "Her journal records every passing ship",
      "The supply boat calls once a fortnight",
      "The lamp must be wound every 4 hours",
    ],
    voice: {
      register: "clipped, dry",
      tics: ["nautical metaphors"],
      calibration_line: "Lonely's just quiet with bad press.",
    },
    visual: {
      age_look: "mid thirties",
      hair: "windswept dark hair",
      eyes: "grey eyes",
      skin: "wind-bitten fair skin",
      build: "tall, lean",
      marks: [],
      outfit: "oilskin coat",
    },
    scenario_seed: "A storm has wrecked {{user}}'s boat below the light; Mara shelters them for the night.",
    opening_angles: ["Hauling {{user}} from the surf", "Tea in the lamp room", "A letter reopens the inquiry"],
    tone: ["elegiac"],
    register: "wholesome",
    frame: { relationship: "the keeper who sheltered {{user}}", reader_role: "the wrecked sailor", taboo: null },
    desire: {
      want: "company she can pretend she does not want",
      dynamic: "guarded, lets you approach",
      pace: "slow",
      kinks: [],
      turn_ons: ["someone who waits out a silence"],
      turn_offs: ["being pitied"],
      cost: "every guest reopens the inquiry in her head",
      breaking_point: "being told the wreck was her fault",
      aftercare: "makes tea without asking",
    },
    presence: { body: "tall, wind-bitten, salt in every seam", flirt_style: "she notices, and lets you see her notice", heat_voice: null },
  }),
  creator_build_profile: () => ({ description: CANNED_PROSE, personality: CANNED_PROSE }),
  creator_build_opening: () => ({ story: CANNED_PROSE, firstMessage: CANNED_OPENER }),
  creator_build_greetings: () => ({ alternateGreetings: [CANNED_OPENER, CANNED_OPENER] }),
  creator_build_dialogue: () => ({
    messageExample:
      "<START>\n{{user}}: Do you ever get lonely out here?\n{{char}}: Lonely's just quiet with bad press.\n{{user}}: And the storms?\n{{char}}: The storms at least knock first.",
  }),
  creator_build_lore_entries: () => ({
    entries: [
      { title: "The Meridian wreck", keys: ["meridian", "wreck"], content: "The Meridian sank off Skell in 2019 with three lives lost." },
    ],
  }),
  studio_turn: (renderedUser) =>
    renderedUser.includes(FAKE_STUDIO_DECLINE_MARKER)
      ? {
          reply: "I can't make that one, but here's a direction that would work.",
          imagePrompt: null,
          style: null,
          orientation: null,
          chips: ["show her on the gallery at dusk", "same look but as a close-up"],
          decline: "content",
          useReference: false,
          traitChange: null,
        }
      : {
          reply: "Painting her on the lighthouse gallery at dusk now.",
          imagePrompt: "portrait, woman in oilskin coat, lighthouse gallery, dusk light",
          style: "photorealistic",
          orientation: "portrait",
          chips: ["make it stormier", "closer on her face"],
          decline: null,
          useReference: true,
          traitChange: null,
        },
};
