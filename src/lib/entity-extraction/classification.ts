// Structural CLASSIFICATION of an extractor response — the tri-state outcome
// (extracted / empty / failed) and the provider stop-reason plumbing it keys off.
// Split out of the flat entity-extraction.ts; the code below is unchanged.
//
// Detection is STRUCTURAL (finish_reason + an explicit `status` field), never by
// keyword-sniffing the prose — extraction runs over NSFW RP where "I'm sorry / I
// can't" is legitimate in-character text.

import type { z } from "zod";
import type { CompletionResponse } from "@/lib/inference/completion-response";
import { normalizeFinishReason, type FinishReason } from "@/lib/inference/finish-reason";
import type { EntityUpsert, MemoryEntity, SceneState } from "@/lib/memory/chat-memory-entities";
import {
  toScene,
  toUpserts,
  type StructuredExtractionSchema,
} from "@/lib/entity-extraction/schema";

/** The OpenAI-shaped JSON body the free-text extraction path reads (also the shape
 *  the fake seam stands in for). Derived from the ONE shared completion schema
 *  (fragility sweep #7) — this used to be a hand-kept parallel interface. */
export type GenerateResponse = CompletionResponse;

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
export type ExtractionFailure = "refusal" | "truncation" | "drift" | "hard_error" | null;

/** The classification result both extraction paths return — the tri-state outcome,
 *  the failure reason (null unless failed), the upserts to write, and the scene
 *  update (null when there is none / when the response wasn't trusted). ONE type,
 *  shared by classifyExtraction and classifyStructured so the two can't drift. */
export interface ClassifiedExtraction {
  outcome: ExtractionOutcome;
  reason: ExtractionFailure;
  upserts: EntityUpsert[];
  scene: SceneState | null;
}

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

const nameKey = (s: string): string => s.trim().toLowerCase();

/**
 * An upsert that restates a roster entry UNCHANGED — same name, and whatever
 * description/state it gives equal the stored ones. It carries no information (the
 * prompt says to omit these), so it is dropped before anything downstream sees it.
 * A model that emits them is copying the roster back — the loop signature.
 */
export function isRosterEcho(u: EntityUpsert, roster: MemoryEntity[]): boolean {
  if (u.op === "forget") return false;
  const key = nameKey(u.name);
  const e = roster.find((r) => nameKey(r.name) === key);
  if (!e) return false;
  const same = (given: string | undefined, stored: string): boolean =>
    given === undefined || given.trim() === stored.trim();
  return same(u.description, e.description) && same(u.state, e.state);
}

export function dropEchoes(upserts: EntityUpsert[], roster: MemoryEntity[]): EntityUpsert[] {
  return roster.length === 0 ? upserts : upserts.filter((u) => !isRosterEcho(u, roster));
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
  recovered: EntityUpsert[] = [],
  roster: MemoryEntity[] = []
): ClassifiedExtraction {
  // A failed response's scene is never trusted — a refused/truncated/drifted body
  // may carry a half-written or hallucinated scene, and a wrong `present` list
  // would flip the presence gate. Scene only flows through on a clean parse.
  if (finishReason === "content_filter")
    return { outcome: "failed", reason: "refusal", upserts: [], scene: null };
  if (finishReason === "length") {
    // A LOOP is not a cut. A small model handed a large roster can start re-emitting
    // the roster as upserts and cycle until any cap (Mistral Small 3 did exactly
    // that on a two-message chunk: 24 unique objects, then the same 24 again —
    // 2026-09-03). Holding the pointer on that "truncation" retries the identical
    // chunk forever, and every retry's recovered objects grow the roster it
    // copies. Once a name repeats, the model has left the new-content regime, so
    // the unique prefix IS the complete answer: commit it and advance.
    //
    // The same verdict when EVERYTHING it managed to emit was a roster echo: a
    // response made only of copies carried nothing, and a copying model does not
    // get to new content by being cut later — it gets there by not copying.
    const loopAt = firstRepeatedName(recovered);
    const prefix = loopAt === -1 ? recovered : recovered.slice(0, loopAt);
    const fresh = dropEchoes(prefix, roster);
    if (loopAt !== -1 || (recovered.length > 0 && fresh.length === 0)) {
      return fresh.length > 0
        ? { outcome: "extracted", reason: null, upserts: fresh, scene: null }
        : { outcome: "empty", reason: null, upserts: [], scene: null };
    }
    return { outcome: "failed", reason: "truncation", upserts: fresh, scene: null };
  }
  if (!parsed) return { outcome: "failed", reason: "drift", upserts: [], scene: null };
  // Parsed cleanly. Explicit nothing_new, or an empty result with no status, is a
  // legitimate empty turn — not a failure. Any entities → extracted. Either way
  // the scene update (if any) is kept: "they walked to the cellar, nothing new to
  // remember" is exactly a scene-only turn.
  const fresh = dropEchoes(parsed.upserts, roster);
  if (parsed.status === "nothing_new" || fresh.length === 0) {
    return { outcome: "empty", reason: null, upserts: [], scene: parsed.scene };
  }
  return { outcome: "extracted", reason: null, upserts: fresh, scene: parsed.scene };
}

/** Classify the STRUCTURED-output path (Concern 1) into the same tri-state the
 *  free-text path uses. `object` is the schema-validated result (never null on a
 *  clean stop) or null on a filtered/failed generation — in which case the
 *  provider stop reason (content_filter/length) is the definitive signal. Reuses
 *  `classifyExtraction` so the two paths are provably identical past the parse. */
/** Index of the first upsert whose (case-folded) name already appeared, or -1. */
export function firstRepeatedName(upserts: EntityUpsert[]): number {
  const seen = new Set<string>();
  for (let i = 0; i < upserts.length; i++) {
    const key = upserts[i]?.name.trim().toLowerCase() ?? "";
    if (seen.has(key)) return i;
    seen.add(key);
  }
  return -1;
}

export function classifyStructured(
  finishReason: FinishReason,
  object: z.infer<typeof StructuredExtractionSchema> | null,
  recovered: EntityUpsert[] = [],
  roster: MemoryEntity[] = []
): ClassifiedExtraction {
  const parsed: ParsedExtraction | null = object
    ? { upserts: toUpserts(object.entities), status: object.status, scene: toScene(object.scene) }
    : null;
  return classifyExtraction(finishReason, parsed, recovered, roster);
}
