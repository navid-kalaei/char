// The six generated character fields, declared ONCE.
//
// Two surfaces render these with different presentation — the redesigned creator
// (`characters/new`, inline wand pills next to the label) and the edit form
// (`character-form.tsx`, wand button under the field). Only the *presentation*
// differs; the field's identity, its copy, its task, and above all the variables
// its wand sends are the same on both. Fragility rules 3 + 11: this is the one
// declaration, so a task gaining a variable is a single edit rather than two
// hand-maintained copies that silently disagree.
//
// The character fields are INTERDEPENDENT: every non-description wand generates
// FROM the description (the root context), which is why each `variables` closure
// takes the whole form rather than its own value.

import type { LlmTask } from "@/lib/prompts/tasks";
import type { CharacterCardInput } from "@/lib/characters/character-card";

/** The card keys that carry a generated free-text field. Narrowed to the string
 *  members so `form[field.key]` is a `string`, never `string[] | number | boolean`. */
export type CharacterFieldKey =
  | "description"
  | "personality"
  | "scenario"
  | "messageExample"
  | "firstMessage";

export interface CharacterFieldDef {
  key: CharacterFieldKey;
  label: string;
  /** Sub-label explaining what the field is for. */
  hint: string;
  placeholder: string;
  rows: number;
  /** The managed task its wand runs. A removed task is a compile error here. */
  task: LlmTask;
  /** Wand label — "Generate x" when empty, "Improve x" once written. */
  wandLabel: (form: CharacterCardInput) => string;
  /** The render variables sent to the task (validated server-side). */
  variables: (form: CharacterCardInput) => Record<string, unknown>;
  /** Monospace body (the dialogue-example block). */
  mono?: boolean;
  /** Which form section the field belongs to. Named rather than index-sliced so
   *  reordering the list can't silently move a field into the wrong section. */
  section: "definition" | "greeting";
}

/** Field order is deliberate: description first (it's the context everything else
 *  is generated from), then the fields that build on it, then the opening message. */
export const CHARACTER_FIELDS: readonly CharacterFieldDef[] = [
  {
    key: "description",
    label: "Description",
    hint: "Who the character is — appearance, background, the core context sent to the model.",
    placeholder: "{{char}} is a centuries-old guardian of the Whispering Woods…",
    rows: 8,
    task: "enhance_description",
    // The only field NOT generated from the description — it IS the description,
    // so its wand enhances an existing draft rather than writing one from context.
    wandLabel: () => "Enhance description",
    variables: (f) => ({ name: f.name, description: f.description }),
    section: "definition",
  },
  {
    key: "personality",
    label: "Personality summary",
    hint: "A short list or sentence of defining traits.",
    placeholder: "warm, protective, quietly playful, fiercely loyal",
    rows: 3,
    task: "generate_personality",
    wandLabel: (f) => (f.personality.trim() ? "Improve personality" : "Generate personality"),
    variables: (f) => ({
      name: f.name,
      description: f.description,
      personality: f.personality,
    }),
    section: "definition",
  },
  {
    key: "scenario",
    label: "Scenario",
    hint: "The situation or setting the conversation opens in.",
    placeholder: "{{user}} has stumbled into the woods at dusk, lost and cold…",
    rows: 3,
    task: "generate_scenario",
    wandLabel: (f) => (f.scenario.trim() ? "Improve scenario" : "Generate scenario"),
    variables: (f) => ({
      name: f.name,
      description: f.description,
      personality: f.personality,
      scenario: f.scenario,
    }),
    section: "definition",
  },
  {
    key: "messageExample",
    label: "Examples of dialogue",
    hint: "Sample exchanges that teach the model the character's voice. Use <START> to separate examples.",
    placeholder:
      '<START>\n{{user}}: Who are you?\n{{char}}: *She tilts her head, eyes glinting.* "A friend, if you\'ll have one."',
    rows: 6,
    task: "generate_dialogue_examples",
    wandLabel: (f) =>
      f.messageExample.trim() ? "Improve example dialogue" : "Generate example dialogue",
    variables: (f) => ({
      name: f.name,
      description: f.description,
      personality: f.personality,
      scenario: f.scenario,
      messageExample: f.messageExample,
    }),
    mono: true,
    section: "definition",
  },
  {
    key: "firstMessage",
    label: "First message",
    hint: "The character's opening message that starts every new chat.",
    placeholder:
      '*A figure steps from between the trees, lantern in hand.* "You\'re a long way from the path, traveler."',
    rows: 5,
    task: "generate_first_message",
    wandLabel: (f) => (f.firstMessage.trim() ? "Improve first message" : "Generate first message"),
    variables: (f) => ({
      name: f.name,
      description: f.description,
      personality: f.personality,
      scenario: f.scenario,
      messageExample: f.messageExample,
      firstMessage: f.firstMessage,
    }),
    section: "greeting",
  },
];

/** The fields of one section, in declaration order. */
export function fieldsIn(section: CharacterFieldDef["section"]): CharacterFieldDef[] {
  return CHARACTER_FIELDS.filter((f) => f.section === section);
}

/** The alternate-greeting wand is not a `CHARACTER_FIELDS` entry — it APPENDS a new
 *  greeting rather than rewriting one field, so it has no `key` and no readOnly lock.
 *  Its variables live here so they stay next to the family they're derived from. */
export const ALTERNATE_GREETING_TASK: LlmTask = "generate_alternate_greeting";

export function alternateGreetingVariables(
  form: CharacterCardInput,
): Record<string, unknown> {
  return {
    name: form.name,
    description: form.description,
    personality: form.personality,
    scenario: form.scenario,
    messageExample: form.messageExample,
    firstMessage: form.firstMessage,
    // Existing greetings ride along as context so the model produces a DISTINCT variant.
    existingGreetings: form.alternateGreetings.filter((g) => g.trim()).join("\n---\n"),
  };
}

/** Shared gate: every non-description wand needs a description to work from. */
export function needsDescriptionHint(form: CharacterCardInput): string | undefined {
  return form.description.trim()
    ? undefined
    : "Write a description first — it's the context generation builds on.";
}

/** The wand's own gate for the description field (it improves a draft, so it needs one). */
export function needsDraftHint(form: CharacterCardInput): string | undefined {
  return form.description.trim()
    ? undefined
    : "Write a draft description first, then enhance it.";
}

/** Per-field disabled hint, picked by which gate applies to that field. */
export function fieldWandHint(
  field: CharacterFieldDef,
  form: CharacterCardInput,
): string | undefined {
  return field.key === "description" ? needsDraftHint(form) : needsDescriptionHint(form);
}
