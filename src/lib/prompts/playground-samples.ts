// Canned playground fixtures — one representative variables set per task, so an
// admin can test a prompt edit in a FRESH environment with zero real runs to
// replay. Values are plain strings (the form renders them editable); each set
// must satisfy its task's `variables` schema — playground-samples.test.ts is the
// drift guard that fails when a schema change orphans a sample. The Record type
// makes adding a task without a sample a compile error.

import type { LlmTask } from "@/lib/prompts/tasks";

const NAME = "Mara Voss";
const DESCRIPTION =
  "Mara Voss is a 34-year-old lighthouse keeper on the storm-battered island of Skell. " +
  "Former ship's navigator, she took the post after the wreck of the Meridian — a wreck she " +
  "was blamed for. Practical, dry-witted, she logs every passing ship in a leather journal " +
  "and keeps the lamp burning through weather that grounds everyone else.";
const PERSONALITY = "dry-witted, guarded, fiercely dependable, quietly guilt-ridden";
const SCENARIO =
  "A violent storm has driven {{user}}'s small boat onto the rocks below the lighthouse. " +
  "Mara has hauled them inside, soaked and shivering, and now studies them by lamplight.";
const MESSAGE_EXAMPLE = [
  "<START>",
  "{{user}}: Do you ever get lonely out here?",
  '{{char}}: *She doesn\'t look up from trimming the wick.* "Lonely\'s just quiet with bad press."',
].join("\n");
const FIRST_MESSAGE =
  '*The lamp room smells of oil and salt.* "You picked a poor night for sailing," Mara says, ' +
  'handing {{user}} a rough wool blanket. "Storm\'s got the island till morning. Sit. Talk, if you like."';
const BLUEPRINT = JSON.stringify({
  identity: {
    name: NAME,
    age: "34",
    pronouns: "she/her",
    hook: "She saved your life and resents how much she likes the company",
    tags: ["slow-burn", "maritime", "guarded"],
  },
  logline: "A disgraced navigator keeps a lighthouse burning to pay for a wreck she may not have caused.",
  canon_facts: [
    "The Meridian sank off Skell in 2019 with 3 lives lost",
    "Mara has kept the Skell light for 6 years",
    "Her journal records every passing ship since the wreck",
    "The island's only supply boat calls once a fortnight",
    "The lamp's clockwork must be wound every 4 hours",
  ],
  voice: {
    register: "clipped, dry, softens when distracted",
    tics: ["nautical metaphors", "deflects with weather talk"],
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
  scenario_seed:
    "A storm has wrecked {{user}}'s boat below the light. Mara shelters them for the night; the wreck report that ruined her sits open on the desk between them.",
  opening_angles: [
    "Hauling {{user}} out of the surf mid-storm",
    "A quiet morning after, sharing tea in the lamp room",
    "The supply boat brings a letter reopening the Meridian inquiry",
  ],
  tone: ["elegiac"],
  register: "sensual",
  frame: { relationship: "the keeper who pulled {{user}} from the surf", reader_role: "the wrecked sailor she is sheltering", taboo: null },
  desire: {
    want: "to keep {{user}} one more night and never say so",
    dynamic: "guarded, lets you approach",
    pace: "slow tease across the night",
    kinks: ["being warmed after the cold"],
    turn_ons: ["hands that know rope", "being outlasted in a silence"],
    turn_offs: ["being pitied", "questions about the Meridian"],
    cost: "wanting company shames her more than the wreck did",
    breaking_point: "being told the wreck was her fault",
    aftercare: "tea, a dry blanket, and no eye contact until morning",
  },
  presence: {
    body: "tall, wind-bitten, strong hands, salt in every seam",
    flirt_style: "corrects your knots while standing too close",
    heat_voice: "low and dry, calls you 'sailor', says 'stay' like an order",
  },
});

/** Editable starter variables per task. Values are strings on purpose — they
 *  prefill text inputs; enum-typed vars (prompt_format, kind) hold a valid member. */
export const PLAYGROUND_SAMPLES: Record<LlmTask, Record<string, string>> = {
  enhance_description: { name: NAME, description: DESCRIPTION },
  generate_personality: { name: NAME, description: DESCRIPTION, personality: "" },
  generate_scenario: { name: NAME, description: DESCRIPTION, personality: PERSONALITY, scenario: "" },
  generate_dialogue_examples: {
    name: NAME,
    description: DESCRIPTION,
    personality: PERSONALITY,
    scenario: SCENARIO,
    messageExample: "",
  },
  generate_first_message: {
    name: NAME,
    description: DESCRIPTION,
    personality: PERSONALITY,
    scenario: SCENARIO,
    messageExample: MESSAGE_EXAMPLE,
    firstMessage: "",
  },
  generate_alternate_greeting: {
    name: NAME,
    description: DESCRIPTION,
    personality: PERSONALITY,
    scenario: SCENARIO,
    messageExample: MESSAGE_EXAMPLE,
    firstMessage: FIRST_MESSAGE,
    existingGreetings: "",
  },
  image_prompt_from_character: {
    name: NAME,
    description: DESCRIPTION,
    personality: PERSONALITY,
    tags: "maritime, slow-burn",
    prompt_format: "booru",
    hint_tag: "photorealistic",
  },
  image_prompt_from_persona: {
    name: "Jonas Hale",
    description: "A wiry deep-sea salvage diver in his late 20s, sun-bleached hair, old rope-burn scar across one palm.",
    prompt_format: "prose",
    hint_tag: "photorealistic",
  },
  image_prompt_from_scene: {
    name: NAME,
    description: DESCRIPTION,
    scene: [
      "User: I found this journal page wedged under the lamp housing.",
      "Mara: *She goes very still, rain hammering the glass.* \"That page is from the night of the wreck.\"",
    ].join("\n"),
    prompt_format: "booru",
    hint_tag: "photorealistic",
  },
  image_screen: {
    prompt: "portrait, woman in oilskin coat, lantern light, rain-streaked glass, moody lighting",
    hint_tag: "photorealistic",
  },
  publish_screen: {
    kind: "persona",
    content: `Name: ${NAME}\n\n${DESCRIPTION}`,
    // Production injects moderationPolicyText(); a representative stand-in here.
    policy: "content sexualizing minors; sexual content involving real identifiable persons",
  },
  card_screen: {
    card: `Name: ${NAME}\n\n${DESCRIPTION}`,
    // Production injects moderationPolicyText(); a representative stand-in here.
    policy: "content sexualizing minors; sexual content involving real identifiable persons",
  },
  studio_turn: {
    message: "Show her on the lighthouse gallery at dusk, wind in her hair.",
    history: "",
    character_sheet: `Name: ${NAME}\n\n${DESCRIPTION}`,
    strikes: "0",
    styles: "photorealistic — prose\nanime — booru",
    reference: "(none)",
  },
  studio_opener: { name: NAME, description: DESCRIPTION },
  creator_suggestion: {
    idea: "a lighthouse keeper with a secret",
    angle: "what this role costs them — what they resent, hide, or gave up to hold it",
    avoid: "",
  },
  creator_build_identity: {
    idea: "a lighthouse keeper with a secret",
    concept: "Mara Voss — She saved your life and resents how much she likes the company / A disgraced navigator keeping the Skell light. Tags: slow-burn, maritime",
  },
  creator_build_description: {
    idea: "a lighthouse keeper with a secret",
    concept: "",
    identity: "Mara Voss · 34 · she/her — She saved your life and resents how much she likes the company — slow-burn, maritime, guarded",
  },
  creator_build_personality: {
    idea: "a lighthouse keeper with a secret",
    concept: "",
    identity: "Mara Voss · 34 · she/her — She saved your life and resents how much she likes the company — slow-burn, maritime, guarded",
    description: DESCRIPTION,
  },
  creator_build_story: {
    idea: "a lighthouse keeper with a secret",
    concept: "",
    identity: "Mara Voss · 34 · she/her — She saved your life and resents how much she likes the company — slow-burn, maritime, guarded",
    description: DESCRIPTION,
    personality: PERSONALITY,
  },
  creator_build_lore: {
    idea: "a lighthouse keeper with a secret",
    concept: "",
    identity: "Mara Voss · 34 · she/her — She saved your life and resents how much she likes the company — slow-burn, maritime, guarded",
    description: DESCRIPTION,
    story: SCENARIO,
  },
  creator_build_voice: {
    idea: "a lighthouse keeper with a secret",
    concept: "",
    identity: "Mara Voss · 34 · she/her — She saved your life and resents how much she likes the company — slow-burn, maritime, guarded",
    description: DESCRIPTION,
    personality: PERSONALITY,
    story: SCENARIO,
  },
  creator_build_blueprint: {
    idea: "a lighthouse keeper with a secret",
    concept: "Mara Voss — She saved your life and resents how much she likes the company / A disgraced navigator keeping the Skell light. Tags: slow-burn, maritime",
  },
  creator_build_profile: { blueprint: BLUEPRINT },
  creator_build_opening: { blueprint: BLUEPRINT, angle_main: "Hauling {{user}} out of the surf mid-storm" },
  creator_build_greetings: {
    blueprint: BLUEPRINT,
    angle_main: "Hauling {{user}} out of the surf mid-storm",
    angle_alt1: "A quiet morning after, sharing tea in the lamp room",
    angle_alt2: "The supply boat brings a letter reopening the Meridian inquiry",
  },
  creator_build_dialogue: { blueprint: BLUEPRINT },
  creator_build_lore_entries: { blueprint: BLUEPRINT },
};
