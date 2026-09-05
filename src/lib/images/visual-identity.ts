// The character's PINNED visual identity — the one structured record every
// image of a character renders from (creator portraits, the studio, the eval).
//
// Why structured: the old 15-word free-text `look` line was re-read by an LLM on
// every image path, and prose re-read by a model is where faces drift. Seven
// tag-shaped fields, written ONCE by the creator blueprint, rendered here into
// whichever prompt family the target image model speaks (catalog
// `promptFormat`). The identity half of a prompt never passes through the LLM
// again — that is what makes it model-agnostic. Per-model tag rules
// (`qualityPrefix`, `negativeDefault`) stay catalog DATA; this module branches
// on the format only.
//
// Pure and client-safe (zod + string ops): creator-schema.ts embeds the schema
// in the blueprint contract, so nothing server-only may be imported here.

import { z } from "zod";
import type { ImageModel } from "@/lib/images/image-catalog";

export type PromptFormat = ImageModel["promptFormat"];

/** Short lowercase tag-like phrases — the booru branch is a plain join. */
const phrase = (max: number) => z.string().trim().min(1).max(max);

export const visualIdentitySchema = z.object({
  /** Apparent age in words, ALWAYS an adult ("late twenties"). */
  age_look: phrase(40),
  /** Colour + length + texture in one phrase ("long wavy auburn hair"). */
  hair: phrase(80),
  // 60, not 40: the model writes "pale, wind-chapped, freckled across the nose"
  // and a tight maxLength made it cut the phrase mid-word (live 2026-09-06).
  eyes: phrase(60),
  skin: phrase(60),
  /** Body type/height; the figure in plain words at sensual/explicit register,
   *  neutral at wholesome (the register rule lives in the blueprint template). */
  build: phrase(100),
  /** 0–3 distinguishing marks or FIXED accessories ("scar over left eyebrow"). */
  marks: z.array(phrase(80)).max(3),
  /** DEFAULT wardrobe — the one field the studio varies freely per image. */
  outfit: phrase(120),
});
export type VisualIdentity = z.infer<typeof visualIdentitySchema>;

/** A studio trait-change proposal: any subset of the traits. STRICT so a
 *  hallucinated key (`gender`, `pose`) is rejected, never silently dropped. */
export const visualIdentityPatchSchema = visualIdentitySchema.partial().strict();
export type VisualIdentityPatch = z.infer<typeof visualIdentityPatchSchema>;

/** The load-bearing FIRST tokens of every image prompt (audit I1/I3): booru
 *  checkpoints weight the opening tokens far above the rest, so a prompt that
 *  never states gender/age lets the checkpoint's bias decide both — a she/her
 *  character came back rendered as a man. Format-aware because `1girl` is
 *  booru vocabulary and pulls a prose photoreal checkpoint toward illustration;
 *  the gender+age half, which carries the signal, is in both branches. */
export function subjectTag(pronouns: string, format: PromptFormat): string {
  const booru = format === "booru";
  switch (pronouns.trim().toLowerCase().split("/")[0]?.trim()) {
    // Not just pronouns: callers hand this the concept's locked `gender` too
    // ("her" / "female" / "woman"). Matching only she/he/they sent those to the
    // genderless default — a WRONG-gender portrait (flaws audit §5.4).
    case "she":
    case "her":
    case "female":
    case "woman":
      return booru ? "1girl, adult woman" : "adult woman";
    case "he":
    case "him":
    case "male":
    case "man":
      return booru ? "1boy, adult man" : "adult man";
    case "they":
    case "them":
    case "nonbinary":
    case "non-binary":
      return booru ? "1person, androgynous, adult" : "androgynous adult";
    default:
      return booru ? "1person, adult" : "adult person";
  }
}

/** Render the pinned identity in the target model's prompt family. `outfit`
 *  is included for portraits (the record alone must render a first avatar) and
 *  left out for studio turns, where the assistant owns the outfit per image.
 *
 *  Both families are a comma list opening on `subjectTag` — the prose branch
 *  differs only in the subject tag (no booru count) and a "wearing" cue. The
 *  first words MUST be the bare subject tag ("adult woman, …"): audit I3's
 *  contract, asserted by creator-build-tests and probe:image-subject. */
export function renderVisualIdentity(
  v: VisualIdentity,
  pronouns: string,
  format: PromptFormat,
  opts: { outfit: boolean },
): string {
  const outfit = opts.outfit ? [format === "booru" ? v.outfit : `wearing ${v.outfit}`] : [];
  return [subjectTag(pronouns, format), v.age_look, v.hair, v.eyes, v.skin, v.build, ...v.marks, ...outfit].join(", ");
}

/** Identity first, scene second — the checkpoint reads the opening tokens as
 *  the subject. Booru joins with a comma; prose with a sentence break. */
export function composeImagePrompt(identity: string, scene: string, format: PromptFormat): string {
  const s = scene.trim();
  if (!s) return identity;
  return format === "booru" ? `${identity}, ${s}` : `${identity.replace(/[.\s]+$/, "")}. ${s}`;
}
