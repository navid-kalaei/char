// Eval fixture schemas + loader (§5 layer 2). One JSON file per case under
// scripts/evals/fixtures/<flow>/*.json, zod-validated at load (fragility rule
// 4) so a malformed fixture fails the run at startup, not mid-spend.
//
// All cases are HAND-WRITTEN synthetic (user decision 2026-08-28): the dev DB
// holds no replayable llm_task_run.variables for these flows and prod rows are
// real users' RP content. The `source` union stays open for a future
// `llm_task_run:<uuid>` seeding pass.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { creatorBlueprintResultSchema } from "../../src/lib/characters/creator-schema.ts";
import { SceneStateSchema, type MemoryEntity } from "../../src/lib/memory/chat-memory-entities.ts";
import { ENTITY_TYPES } from "../../src/lib/memory/entity-types.ts";
import type { ChatMessage } from "../../src/lib/chat/chats.ts";

export const EVAL_FLOWS = ["chargen", "memory", "summariser", "imageprompt"] as const;
export type EvalFlow = (typeof EVAL_FLOWS)[number];

const FIXTURES_DIR = path.join(process.cwd(), "scripts", "evals", "fixtures");

const sourceSchema = z.union([z.literal("hand"), z.string().regex(/^llm_task_run:[0-9a-f-]{36}$/)]);

const caseBase = {
  id: z.string().regex(/^[a-z0-9-]{3,64}$/),
  source: sourceSchema,
  notes: z.string().optional(),
};

// ── chargen ──────────────────────────────────────────────────────────────────
// The four dialogue-bearing creator build tasks. The case carries ONE blueprint
// object; the loader derives the task's exact `variables` from it (blueprint →
// JSON string, angles → opening_angles), so a fixture can't drift from the
// registry's variable contract.

export const CHARGEN_TASKS = [
  "creator_build_profile",
  "creator_build_opening",
  "creator_build_greetings",
  "creator_build_dialogue",
] as const;
export type ChargenTask = (typeof CHARGEN_TASKS)[number];

export const chargenCaseSchema = z.object({
  ...caseBase,
  task: z.enum(CHARGEN_TASKS),
  blueprint: creatorBlueprintResultSchema,
});
export type ChargenCase = z.infer<typeof chargenCaseSchema>;

/** The registry-shaped variables for one chargen case (the runner hands these
 *  straight to runPlaygroundTest, which re-validates via the task schema). */
export function chargenVariables(c: ChargenCase): Record<string, unknown> {
  const blueprint = JSON.stringify(c.blueprint);
  const [main = "", alt1 = "", alt2 = ""] = c.blueprint.opening_angles;
  switch (c.task) {
    case "creator_build_profile":
    case "creator_build_dialogue":
      return { blueprint };
    case "creator_build_opening":
      return { blueprint, angle_main: main };
    case "creator_build_greetings":
      return { blueprint, angle_main: main, angle_alt1: alt1, angle_alt2: alt2 };
  }
}

// ── memory ───────────────────────────────────────────────────────────────────

const transcriptSchema = z
  .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1) }))
  .min(2);

/** Fixture roster entries are the light shape; the loader inflates them into
 *  full MemoryEntity rows (ids/seqs synthetic — extraction only reads
 *  name/aliases/type/description/state). */
const rosterEntrySchema = z.object({
  name: z.string().min(1),
  type: z.enum(ENTITY_TYPES),
  description: z.string().default(""),
  state: z.string().default(""),
  aliases: z.array(z.string()).default([]),
});

export const goldenEntitySchema = z.object({
  name: z.string().min(1),
  aliases: z.array(z.string()).default([]),
  type: z.enum(ENTITY_TYPES),
  /** Facts the extracted description/state should reflect — judged by the
   *  faithfulness judge, not string-matched. Documentation for the labeler. */
  mustFacts: z.array(z.string()).default([]),
  /** Not counted against recall (a reasonable extractor may skip it), but a
   *  valid match for precision. Ambiguous labels awaiting adjudication say why. */
  optional: z.boolean().default(false),
  adjudicate: z.string().optional(),
});
export type GoldenEntity = z.infer<typeof goldenEntitySchema>;

export const memoryCaseSchema = z.object({
  ...caseBase,
  characterName: z.string().min(1),
  userName: z.string().min(1),
  transcript: transcriptSchema,
  roster: z.array(rosterEntrySchema).default([]),
  currentScene: SceneStateSchema.nullish(),
  golden: z.object({
    entities: z.array(goldenEntitySchema),
    /** Names that must NOT be extracted as entities (precision traps). */
    forbidden: z.array(z.string()).default([]),
    scene: SceneStateSchema.partial().nullish(),
  }),
});
export type MemoryCase = z.infer<typeof memoryCaseSchema>;

/** Inflate a fixture transcript into ChatMessage rows (synthetic timestamps).
 *  The stored role for the model's side is "character", not "assistant". */
export function toChatMessages(transcript: { role: "user" | "assistant"; content: string }[]): ChatMessage[] {
  const base = Date.parse("2026-01-01T00:00:00Z");
  return transcript.map((m, i) => ({
    role: m.role === "assistant" ? "character" : "user",
    content: m.content,
    at: base + i * 60_000,
  }));
}

/** Inflate fixture roster entries into full MemoryEntity rows. */
export function toRoster(caseId: string, roster: z.infer<typeof rosterEntrySchema>[]): MemoryEntity[] {
  const base = Date.parse("2026-01-01T00:00:00Z");
  return roster.map((r, i) => ({
    id: `eval-${caseId}-${i}`,
    ref: `eval${i}`,
    chatId: `eval-${caseId}`,
    type: r.type,
    name: r.name,
    aliases: r.aliases,
    description: r.description,
    state: r.state,
    pinned: false,
    salience: 100,
    origin: "extracted",
    sourceSeq: null,
    firstSeenSeq: 1,
    lastSeenSeq: 1,
    promotedTo: null,
    createdAt: base,
    updatedAt: base,
  }));
}

// ── summariser ───────────────────────────────────────────────────────────────

export const summariserCaseSchema = z.object({
  ...caseBase,
  characterName: z.string().min(1),
  userName: z.string().min(1),
  transcript: transcriptSchema,
  previousSummary: z.string().default(""),
});
export type SummariserCase = z.infer<typeof summariserCaseSchema>;

// ── imageprompt ──────────────────────────────────────────────────────────────
// The LLM tasks that WRITE image prompts (the text half of the image bench —
// docs/operations/evals.md). A case carries the task's own variables minus the
// catalog-supplied `prompt_format`/`hint_tag` (the runner supplies those per
// format), the card's pronouns (subject-anchor grader), and `canon` — the text
// the judge checks the prompt's visual claims against.

export const IMAGE_PROMPT_TASKS = [
  "image_prompt_from_character",
  "image_prompt_from_persona",
  "image_prompt_from_scene",
  "studio_turn",
] as const;
export type ImagePromptTask = (typeof IMAGE_PROMPT_TASKS)[number];

export const imagePromptCaseSchema = z.object({
  ...caseBase,
  task: z.enum(IMAGE_PROMPT_TASKS),
  pronouns: z.string().min(1),
  /** Which prompt formats to derive (studio_turn ignores this — it picks a style). */
  formats: z.array(z.enum(["booru", "prose"])).min(1).default(["booru", "prose"]),
  /** Must the prompt OPEN on the subject? False for a studio turn with a pinned
   *  look, where the server prepends the identity and the model must not. */
  subject_open: z.boolean().default(true),
  hint_tag: z.string().default("photorealistic"),
  /** The task's variables, verbatim, minus prompt_format/hint_tag. */
  variables: z.record(z.string(), z.string()),
  /** What the prompt must stay faithful to (card, persona, scene, sheet). */
  canon: z.string().min(1),
});
export type ImagePromptCase = z.infer<typeof imagePromptCaseSchema>;

// ── loader ───────────────────────────────────────────────────────────────────

type AnyCase = ChargenCase | MemoryCase | SummariserCase | ImagePromptCase;
const CASE_SCHEMAS: Record<EvalFlow, z.ZodType<AnyCase>> = {
  chargen: chargenCaseSchema,
  memory: memoryCaseSchema,
  summariser: summariserCaseSchema,
  imageprompt: imagePromptCaseSchema,
};

export interface LoadedFixtures<T> {
  flow: EvalFlow;
  cases: T[];
}

/** Load + validate every fixture of one flow. Throws (fail-loud) on a missing
 *  directory, unparseable JSON, schema violation, or duplicate case id. */
export function loadFixtures(flow: "chargen"): LoadedFixtures<ChargenCase>;
export function loadFixtures(flow: "memory"): LoadedFixtures<MemoryCase>;
export function loadFixtures(flow: "summariser"): LoadedFixtures<SummariserCase>;
export function loadFixtures(flow: "imageprompt"): LoadedFixtures<ImagePromptCase>;
export function loadFixtures(flow: EvalFlow): LoadedFixtures<AnyCase>;
export function loadFixtures(flow: EvalFlow): LoadedFixtures<AnyCase> {
  const dir = path.join(FIXTURES_DIR, flow);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  if (files.length === 0) throw new Error(`no fixtures in ${dir}`);
  const seen = new Set<string>();
  const cases = files.map((f) => {
    const raw: unknown = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
    const parsed = CASE_SCHEMAS[flow].safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new Error(`fixture ${flow}/${f} invalid: ${detail}`);
    }
    if (seen.has(parsed.data.id)) throw new Error(`duplicate fixture id "${parsed.data.id}" (${flow}/${f})`);
    seen.add(parsed.data.id);
    return parsed.data;
  });
  return { flow, cases };
}
