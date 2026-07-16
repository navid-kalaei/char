// Structural CLASSIFICATION of an extractor response — the tri-state outcome
// (extracted / empty / failed) and the provider stop-reason plumbing it keys off.
// Split out of the flat entity-extraction.ts; the code below is unchanged.
//
// Detection is STRUCTURAL (finish_reason + an explicit `status` field), never by
// keyword-sniffing the prose — extraction runs over NSFW RP where "I'm sorry / I
// can't" is legitimate in-character text.

import type { z } from "zod";
import { normalizeFinishReason, type FinishReason } from "@/lib/inference/finish-reason";
import type { EntityUpsert, SceneState } from "@/lib/memory/chat-memory-entities";
import {
  toScene,
  toUpserts,
  type StructuredEntitySchema,
  type StructuredSceneSchema,
} from "@/lib/entity-extraction/schema";

/** The OpenAI-shaped JSON body the free-text extraction path reads (also the shape
 *  the fake seam stands in for). Only the fields the extractor consumes. */
export interface GenerateResponse {
  choices?: Array<{
    message?: { content?: string };
    text?: string;
    /** OpenAI/OpenRouter-normalized stop reason ("stop" | "length" | "content_filter" …). */
    finish_reason?: string | null;
    /** OpenRouter passes the provider's own reason through here when it differs. */
    native_finish_reason?: string | null;
  }>;
  /** Anthropic-native top-level stop reason ("end_turn" | "max_tokens" | …). */
  stop_reason?: string | null;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cost?: number };
  error?: { message?: string };
}

/**
 * Tri-state extraction outcome (Concern 1b) — replaces the old `refused` boolean,
 * which collapsed prose-refusal, output-truncation, format-drift and legit-empty
 * into one flag (and advanced the pointer on all four, permanently losing a failed
 * window's facts). The remedies differ per outcome, so we distinguish them:
 *   - "extracted": valid schema, ≥1 upsert          → write + advance pointer + bill
 *   - "empty":     valid schema, nothing new         → advance pointer, no write, bill
 *   - "failed":    refusal / truncation / drift      → HOLD pointer (retry next turn)
 * Detection is STRUCTURAL (finish_reason + an explicit `status` field), never by
 * keyword-sniffing the prose — extraction runs over NSFW RP where "I'm sorry / I
 * can't" is legitimate in-character text (see docs/roadmap, Concern 1b).
 */
export type ExtractionOutcome = "extracted" | "empty" | "failed";
/** Why a "failed" outcome failed (null for extracted/empty). */
export type ExtractionFailure = "refusal" | "truncation" | "drift" | null;

/** The tolerant parse of the model text: upserts plus the explicit `status` (null
 *  when the field is absent, which classifyExtraction treats as legit-empty only
 *  if there are also no entities), plus the optional `scene` update (roadmap P2 —
 *  null when the model omitted it, i.e. unchanged). `null` return = no usable
 *  JSON at all. */
export interface ParsedExtraction {
  upserts: EntityUpsert[];
  status: "ok" | "nothing_new" | null;
  scene: SceneState | null;
}

/** Pick which of an OpenAI-shaped response's stop-reason FIELDS carries the value
 *  (finish_reason → native_finish_reason → Anthropic top-level stop_reason), then
 *  hand the raw string to the ONE canonical {@link normalizeFinishReason}. Every
 *  spelling normalization (`max_tokens`→`length`, `content_filtered`→`content_filter`,
 *  …) lives there, not here — this only resolves the field. Absent → `"other"`. */
export function readFinishReason(json: GenerateResponse): FinishReason {
  const choice = json.choices?.[0];
  const raw = choice?.finish_reason ?? choice?.native_finish_reason ?? json.stop_reason;
  return normalizeFinishReason(raw);
}

/**
 * Turn (stop reason, parse) into the tri-state — STRUCTURAL detection only:
 *   content_filter → failed(refusal)    · length → failed(truncation)
 *   unparseable    → failed(drift)       · parsed → status/entities decide empty|extracted
 * A stop reason of content_filter/length overrides the parse — a truncated body's
 * WHOLE-object parse is untrustworthy (the outer `}` may be missing). But on
 * `length` we still surface any COMPLETE entity objects recovered from the cut-off
 * array (`recovered`, Concern 5): the outcome stays failed(truncation) so the
 * pointer HOLDS and the call isn't billed, but the caller writes those complete
 * objects so a fact-dense slice isn't an all-or-nothing loss. `recovered` is []
 * for every non-length path.
 */
export function classifyExtraction(
  finishReason: FinishReason,
  parsed: ParsedExtraction | null,
  recovered: EntityUpsert[] = []
): {
  outcome: ExtractionOutcome;
  reason: ExtractionFailure;
  upserts: EntityUpsert[];
  scene: SceneState | null;
} {
  // A failed response's scene is never trusted — a refused/truncated/drifted body
  // may carry a half-written or hallucinated scene, and a wrong `present` list
  // would flip the presence gate. Scene only flows through on a clean parse.
  if (finishReason === "content_filter")
    return { outcome: "failed", reason: "refusal", upserts: [], scene: null };
  if (finishReason === "length")
    return { outcome: "failed", reason: "truncation", upserts: recovered, scene: null };
  if (!parsed) return { outcome: "failed", reason: "drift", upserts: [], scene: null };
  // Parsed cleanly. Explicit nothing_new, or an empty result with no status, is a
  // legitimate empty turn — not a failure. Any entities → extracted. Either way
  // the scene update (if any) is kept: "they walked to the cellar, nothing new to
  // remember" is exactly a scene-only turn.
  if (parsed.status === "nothing_new" || parsed.upserts.length === 0) {
    return { outcome: "empty", reason: null, upserts: [], scene: parsed.scene };
  }
  return { outcome: "extracted", reason: null, upserts: parsed.upserts, scene: parsed.scene };
}

/** Classify the STRUCTURED-output path (Concern 1) into the same tri-state the
 *  free-text path uses. `object` is the schema-validated result (never null on a
 *  clean stop) or null on a filtered/failed generation — in which case the
 *  provider stop reason (content_filter/length) is the definitive signal. Reuses
 *  `classifyExtraction` so the two paths are provably identical past the parse. */
export function classifyStructured(
  finishReason: FinishReason,
  object: {
    status: "ok" | "nothing_new";
    entities: z.infer<typeof StructuredEntitySchema>[];
    scene?: z.infer<typeof StructuredSceneSchema> | null;
  } | null,
  recovered: EntityUpsert[] = []
): {
  outcome: ExtractionOutcome;
  reason: ExtractionFailure;
  upserts: EntityUpsert[];
  scene: SceneState | null;
} {
  const parsed: ParsedExtraction | null = object
    ? { upserts: toUpserts(object.entities), status: object.status, scene: toScene(object.scene) }
    : null;
  return classifyExtraction(finishReason, parsed, recovered);
}
