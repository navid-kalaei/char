// The extractor's OUTPUT CONTRACT — the schemas the model's answer is validated
// against, and the prompts DERIVED from them. Split out of the flat
// entity-extraction.ts; the code below is unchanged.
//
// SYSTEM_PROMPT / COMBINED_SYSTEM_PROMPT live HERE, not in src/lib/prompts/,
// because they are DERIVED constants: the prose frame comes from prompts/memory.ts
// (the single-source home for the wording) and the `{...}` shape span is
// EXTRACTION_SHAPE_HINT, rendered from the parser schema below. Keeping the
// derivation next to the schema is what makes prompt-vs-parser drift impossible.

import { z } from "zod";
import {
  isEntityType,
  ENTITY_TYPES,
  type EntityUpsert,
  type SceneState,
} from "@/lib/memory/chat-memory-entities";
import { buildExtractorSystemPrompt, COMBINED_SYSTEM_PROMPT_SUFFIX } from "@/lib/prompts/memory";

// ── The output contract, ONE source of truth (audit item #6) ─────────────────
// The parser schema below is defined FIRST; `SYSTEM_PROMPT`'s prose JSON shape is
// then DERIVED from it (EXTRACTION_SHAPE_HINT), so the prompt can never tell the
// model a shape the parser doesn't accept. The strict structured-output schema
// (StructuredEntitySchema, further down) is DELIBERATELY a separate schema — see
// the long comment there; do not collapse them.

// Edge validation only — the lib clamps/cleans. Unknown ops/types are dropped.
// DELIBERATELY lenient: `type` is `z.string()` (not the ENTITY_TYPES enum) so an
// off-vocabulary type PARSES and is then dropped by `isEntityType`, rather than
// failing the whole parse. The strict structured schema is the tight counterpart.
export const UpsertSchema = z.object({
  type: z.string(),
  name: z.string(),
  aliases: z.array(z.string()).optional(),
  description: z.string().optional(),
  state: z.string().optional(),
  op: z.enum(["upsert", "forget"]).optional(),
});
// `status` is the explicit "nothing_new" signal (Concern 1b) — optional here so an
// older-shaped `{"entities":[…]}` still parses; its ABSENCE is treated as legit-empty
// only when entities is also empty (classifyExtraction). `entities` defaults to []
// so a bare `{"status":"nothing_new"}` is a valid empty result, not a parse failure.
// Scene update (roadmap P2): the CURRENT scene the extractor maintains alongside
// the entity upserts — same call, no extra model round-trip. Optional at the top
// level because the prompt tells the model to OMIT it when the scene is
// unchanged (omitted → no new snapshot row, the prior one stands). Note `note`
// is deliberately absent — that field is user-only (the "(scene: …)" verb).
export const SceneUpdateSchema = z.object({
  location: z.string().optional(),
  time: z.string().optional(),
  inProgress: z.string().optional(),
  present: z.array(z.string()).optional(),
});
export const ExtractionSchema = z.object({
  status: z.enum(["ok", "nothing_new"]).optional(),
  entities: z.array(UpsertSchema).default([]),
  scene: SceneUpdateSchema.optional(),
});

// Peel Optional/Nullable/Default wrappers to reach the underlying type node.
function unwrapSchema(s: z.ZodTypeAny): z.ZodTypeAny {
  while (s instanceof z.ZodOptional || s instanceof z.ZodNullable || s instanceof z.ZodDefault) {
    s = s.unwrap() as z.ZodTypeAny;
  }
  return s;
}
// Render a Zod object/array/enum/string as the compact JSON-shape HINT embedded in
// SYSTEM_PROMPT, so the prompt can't drift from the parser:
//   string → "...", enum → "a|b", array<T> → [<T>], object → {"k":<v>,...} (decl order).
// `enumOverrides` supplies the closed vocab for fields the LENIENT schema keeps as
// `z.string()` on purpose (entity `type`, sourced from the ONE place it's defined —
// ENTITY_TYPES). Uses only public zod v4 introspection (.shape/.unwrap/.options/.element).
function describeJsonShape(
  schema: z.ZodTypeAny,
  enumOverrides: Record<string, readonly string[]> = {},
  key?: string
): string {
  if (key && enumOverrides[key]) return `"${enumOverrides[key].join("|")}"`;
  const s = unwrapSchema(schema);
  if (s instanceof z.ZodEnum) return `"${(s.options as string[]).join("|")}"`;
  if (s instanceof z.ZodString) return '"..."';
  if (s instanceof z.ZodArray) return `[${describeJsonShape(s.element as z.ZodTypeAny, enumOverrides)}]`;
  if (s instanceof z.ZodObject) {
    const shape = s.shape as Record<string, z.ZodTypeAny>;
    const body = Object.entries(shape)
      .map(([k, v]) => `"${k}":${describeJsonShape(v, enumOverrides, k)}`)
      .join(",");
    return `{${body}}`;
  }
  return '"..."'; // defensive: any node type we don't special-case renders as a string
}
// The prose JSON shape sent on every extraction call, DERIVED from ExtractionSchema
// (+ ENTITY_TYPES for the `type` enum the lenient schema leaves as a bare string).
// Pinned byte-identical by scripts/memory-tests.ts; editing the schema/vocab changes
// this string and trips that golden, forcing the wire change to be acknowledged.
export const EXTRACTION_SHAPE_HINT = describeJsonShape(ExtractionSchema, { type: ENTITY_TYPES });

// Exported for the gated live-provider probe (scripts/structured-nsfw-probe.ts,
// npm run probe:structured-nsfw / 1.2 gap-1) so it validates the EXACT prompt the
// real extraction path sends — not a drifted copy. The prose FRAME lives in
// prompts/memory.ts (audit item #5); the `{...}` shape span is the derived
// EXTRACTION_SHAPE_HINT passed in here so it can't diverge from the parser.
export const SYSTEM_PROMPT = buildExtractorSystemPrompt(EXTRACTION_SHAPE_HINT);

// STRICT schema for the provider structured-output path (Concern 1). This is a
// DELIBERATELY SEPARATE schema from the lenient `UpsertSchema`/`ExtractionSchema`
// above — NOT drift, and it must NOT be collapsed into them (audit item #6). The
// two encode the same contract for two different wire disciplines:
//   • lenient (above)  — parses free-text model output tolerantly: fields are
//     `.optional()` and `type` is a bare `z.string()`, so slightly-off output
//     still parses and is cleaned/dropped downstream instead of hard-failing.
//   • strict (here)    — every field is present and `.nullable()`, NOT
//     `.optional()`/`.nullish()`, because OpenAI strict json_schema (and the tool
//     mode Anthropic/OpenRouter use) requires all keys and REJECTS optional/nullish,
//     returning a spurious `content_filter` if you use them (AI SDK
//     no-object-generated-content-filter troubleshooting). Making one schema serve
//     both would either loosen the strict path (→ content_filter) or tighten the
//     tolerant path (→ needless parse failures).
// The AI SDK picks the wire format per provider from this one Zod schema; we don't
// hand-encode response_format vs. tools. Null values are coerced back to undefined
// by `toUpserts`, so downstream sees the exact same EntityUpsert shape as the parser.
export const StructuredEntitySchema = z.object({
  type: z.string(),
  name: z.string(),
  aliases: z.array(z.string()).nullable(),
  description: z.string().nullable(),
  state: z.string().nullable(),
  op: z.enum(["upsert", "forget"]).nullable(),
});
// Exported (with the schema name/description) for the gated live-provider probe
// (scripts/structured-nsfw-probe.ts / 1.2 gap-1) so it exercises the SAME strict
// schema the real structured path sends.
// Strict counterpart of SceneUpdateSchema — all keys present, `.nullable()` (the
// same strict-json_schema rule as StructuredEntitySchema). The whole object is
// nullable: `scene: null` is the structured spelling of "unchanged, omit".
export const StructuredSceneSchema = z.object({
  location: z.string().nullable(),
  time: z.string().nullable(),
  inProgress: z.string().nullable(),
  present: z.array(z.string()).nullable(),
});
export const StructuredExtractionSchema = z.object({
  status: z.enum(["ok", "nothing_new"]),
  entities: z.array(StructuredEntitySchema),
  scene: StructuredSceneSchema.nullable(),
});
export const STRUCTURED_SCHEMA_NAME = "memory_extraction";
export const STRUCTURED_SCHEMA_DESCRIPTION =
  "Newly-introduced entities or changes to known ones from the roleplay transcript.";

// Concern 6 — the SHARED-PASS schema/prompt: one structured call returns BOTH a
// prose running summary AND the entity upserts, so memory maintenance is a single
// billed model call instead of a summariser + an extractor. Same strict-schema
// rules as StructuredExtractionSchema (all keys present; the extractor path is
// structured-only). Gated behind `memoryCombinedPass` (OFF by default) and A/B'd
// against the two-call path via `probe:combined-memory` before it can be enabled.
export const COMBINED_SYSTEM_PROMPT = SYSTEM_PROMPT + COMBINED_SYSTEM_PROMPT_SUFFIX;
export const StructuredCombinedSchema = z.object({
  summary: z.string(),
  status: z.enum(["ok", "nothing_new"]),
  entities: z.array(StructuredEntitySchema),
  scene: StructuredSceneSchema.nullable(),
});
export const STRUCTURED_COMBINED_SCHEMA_NAME = "memory_maintenance";
export const STRUCTURED_COMBINED_SCHEMA_DESCRIPTION =
  "A refreshed running summary PLUS newly-introduced entities or changes from the transcript.";

/** Map raw entity rows (from either the tolerant parse or the strict structured
 *  object) to validated EntityUpserts. Drops unknown types / empty names and
 *  coerces `null` (structured schema) to `undefined` so both paths converge on the
 *  identical shape the store expects. */
export function toUpserts(
  entities: Array<{
    type: string;
    name: string;
    aliases?: string[] | null;
    description?: string | null;
    state?: string | null;
    op?: "upsert" | "forget" | null;
  }>
): EntityUpsert[] {
  return entities
    .filter((e) => isEntityType(e.type) && e.name.trim().length > 0)
    .map((e) => ({
      type: e.type as EntityUpsert["type"],
      name: e.name,
      aliases: e.aliases ?? undefined,
      description: e.description ?? undefined,
      state: e.state ?? undefined,
      op: e.op ?? undefined,
    }));
}

/** Map a raw scene object (tolerant parse or strict structured, null-coerced) to
 *  a SceneState, or null when there is no update. All-empty → null: an empty
 *  scene object means "no update", never "wipe the scene". Trims every field;
 *  the store's write chokepoint (appendSceneSnapshot) applies the size caps. */
export function toScene(
  raw:
    | {
        location?: string | null;
        time?: string | null;
        inProgress?: string | null;
        present?: string[] | null;
      }
    | null
    | undefined
): SceneState | null {
  if (!raw) return null;
  const location = raw.location?.trim() || undefined;
  const time = raw.time?.trim() || undefined;
  const inProgress = raw.inProgress?.trim() || undefined;
  const present = (raw.present ?? []).map((n) => (n ?? "").trim()).filter(Boolean);
  if (!location && !time && !inProgress && present.length === 0) return null;
  return { location, time, inProgress, present };
}
