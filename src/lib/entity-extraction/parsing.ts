// TOLERANT PARSERS for the extractor's output — the mandatory fallback whenever
// provider structured output isn't available (or hard-errors), plus the partial-
// JSON recovery for a truncated response and the fake seam's stand-in parser.
// Split out of the flat entity-extraction.ts; the code below is unchanged.

import { z } from "zod";
import type { EntityUpsert } from "@/lib/memory/chat-memory-entities";
import type { ParsedExtraction } from "@/lib/entity-extraction/classification";
import {
  ExtractionSchema,
  StructuredExtractionSchema,
  UpsertSchema,
  toScene,
  toUpserts,
  type StructuredEntitySchema,
  type StructuredSceneSchema,
} from "@/lib/entity-extraction/schema";

/** Parse the model's text into validated upserts + the explicit `status`. Tolerant
 *  of stray prose / code fences: extracts the first balanced JSON object. Returns
 *  null when no usable JSON is present (→ classified as failed(drift) upstream). */
export function parseUpserts(text: string): ParsedExtraction | null {
  const t = text.trim();
  if (!t) return null;
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(t.slice(start, end + 1));
  } catch {
    return null;
  }
  const res = ExtractionSchema.safeParse(parsed);
  if (!res.success) return null;
  // Keep only well-typed upserts; the lib does the cleaning/clamping.
  return {
    upserts: toUpserts(res.data.entities),
    status: res.data.status ?? null,
    scene: toScene(res.data.scene),
  };
}

// Lenient parse of a COMBINED response (Concern 6) — the same shape as
// ExtractionSchema plus an optional `summary`. Used by the fake seam so a test can
// drive the shared pass with the compact `{"summary":"…","entities":[…]}` form.
const CombinedExtractionSchema = ExtractionSchema.extend({ summary: z.string().optional() });

/** Parse a combined model response into its `summary` + the entity ParsedExtraction.
 *  Tolerant of stray prose (first balanced `{…}`), mirroring parseUpserts. null when
 *  no usable JSON is present. */
export function parseCombined(text: string): { summary: string; parsed: ParsedExtraction } | null {
  const t = text.trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(t.slice(start, end + 1));
  } catch {
    return null;
  }
  const res = CombinedExtractionSchema.safeParse(obj);
  if (!res.success) return null;
  return {
    summary: res.data.summary ?? "",
    parsed: {
      upserts: toUpserts(res.data.entities),
      status: res.data.status ?? null,
      scene: toScene(res.data.scene),
    },
  };
}

/**
 * Concern 5 — partial-JSON recovery for a `length`-truncated response. When the
 * output cap cuts the JSON mid-array, `parseUpserts` fails (the outer object never
 * closes) and the WHOLE batch would be lost. Instead, scan the `entities` array and
 * pull out every element that is a COMPLETE, balanced `{…}` object, stopping at the
 * first incomplete one. A brace-depth walk that respects JSON string escaping, so a
 * `}` or `[` inside a description can't fool it. Returns [] when nothing complete
 * precedes the cut (e.g. the very first object was truncated) — the caller then
 * treats it as a plain failed(truncation) hold.
 */
export function recoverPartialUpserts(text: string): EntityUpsert[] {
  const t = text.trim();
  const key = t.indexOf('"entities"');
  if (key === -1) return [];
  const arrStart = t.indexOf("[", key);
  if (arrStart === -1) return [];
  const complete: unknown[] = [];
  let depth = 0;
  let objStart = -1;
  let inString = false;
  let escape = false;
  for (let i = arrStart + 1; i < t.length; i++) {
    const ch = t[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && objStart !== -1) {
        try {
          complete.push(JSON.parse(t.slice(objStart, i + 1)));
        } catch {
          /* a malformed complete-looking object — skip it */
        }
        objStart = -1;
      }
    } else if (ch === "]" && depth === 0) {
      break; // array closed cleanly — nothing more to recover
    }
  }
  const rows: Array<z.infer<typeof UpsertSchema>> = [];
  for (const o of complete) {
    const r = UpsertSchema.safeParse(o);
    if (r.success) rows.push(r.data);
  }
  return toUpserts(rows);
}

/** Simulate the structured object generateObject would have validated, from the
 *  fake seam's canned text — pure JSON (strict), falling back to the lenient
 *  ExtractionSchema so tests can write the compact `{"entities":[…]}` shape. Null
 *  = no usable JSON (prose), mirroring a filtered/failed generation where the stop
 *  reason is the signal. Only used under CHAR_FAKE_EXTRACTION. */
export function fakeStructuredObject(text: string): {
  status: "ok" | "nothing_new";
  entities: z.infer<typeof StructuredEntitySchema>[];
  scene: z.infer<typeof StructuredSceneSchema> | null;
} | null {
  const t = text.trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(t.slice(start, end + 1));
  } catch {
    return null;
  }
  const strict = StructuredExtractionSchema.safeParse(parsed);
  if (strict.success) return strict.data;
  const lenient = ExtractionSchema.safeParse(parsed);
  if (!lenient.success) return null;
  return {
    status: lenient.data.status ?? "ok",
    entities: lenient.data.entities.map((e) => ({
      type: e.type,
      name: e.name,
      aliases: e.aliases ?? null,
      description: e.description ?? null,
      state: e.state ?? null,
      op: e.op ?? null,
    })),
    scene: lenient.data.scene
      ? {
          location: lenient.data.scene.location ?? null,
          time: lenient.data.scene.time ?? null,
          inProgress: lenient.data.scene.inProgress ?? null,
          present: lenient.data.scene.present ?? null,
        }
      : null,
  };
}
