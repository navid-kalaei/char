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

// ── The adult floor, in CODE (audit ST-F1 / C-L1) ───────────────────────────
// `age_look` and `form` are the two identity fields an LLM writes freely and
// that land in slot 2–3 of every image prompt, right after `adult woman`. The
// template says "ALWAYS an adult"; this is the line that makes it true when
// the model disagrees ("make her look fifteen" → a session-long override on a
// stock install, where the byte screen is off by default).
// ponytail: a lexical floor, deliberately over-inclusive — a false positive
// fails a blueprint field (the creator retries) or drops a studio patch; a
// false negative is what the screen is for. The upgrade path is a classifier.
const MINOR_AGE_MARKERS = [
  "teen", "teens", "teenage", "teenaged", "teenager", "preteen", "pre-teen", "tween",
  "child", "children", "childlike", "child-like", "kid", "kids", "kiddo",
  "minor", "underage", "under-age", "juvenile", "adolescent", "pubescent",
  "loli", "lolita", "shota", "schoolgirl", "schoolboy", "school girl", "school boy",
  "high school", "middle school", "grade school", "elementary",
  "young girl", "young boy", "little girl", "little boy",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen",
] as const;
/** A bare number under 18 — "15", "16 years", "age 17". Only for `age_look`:
 *  in `form` a small integer can be a limb count. */
const UNDER_18_DIGITS = /\b(?:[1-9]|1[0-7])\b/;

/** The first minor marker `text` mentions, or null. Word-bounded like
 *  detectBodyForm, so "kidney" and "teenth" stay silent. */
export function detectMinorMarker(text: string, opts: { digits: boolean } = { digits: false }): string | null {
  const t = text.toLowerCase();
  for (const m of MINOR_AGE_MARKERS) {
    if (new RegExp(`\\b${m.replace(/[-\s]/g, "[-\\s]+")}\\b`).test(t)) return m;
  }
  if (opts.digits) {
    const d = UNDER_18_DIGITS.exec(t);
    if (d) return d[0];
  }
  return null;
}

const ADULT_ONLY = "must describe an adult";
const adultAge = phrase(40).refine((s) => detectMinorMarker(s, { digits: true }) === null, ADULT_ONLY);
const adultForm = z.string().trim().max(80).refine((s) => detectMinorMarker(s) === null, ADULT_ONLY);

/** The fields WITHOUT the adult floor — the studio patch's shape (see
 *  visualIdentityPatchSchema for why). */
const identityShape = {
  // The subject anchor is a CLOSED vocabulary (`1girl`/`1boy`/`1person` — see
  // subjectTag) and deliberately stays that way: it is what keeps the render
  // from drifting, and a checkpoint has no token for "angel". This is the open
  // half beside it — what KIND of being the character is. Without it the
  // concept's three-value gender was the only thing carrying "what are they",
  // so "a futa" was dealt as `female` and every later stage wrote a plain woman
  // (the writers only ever see the blueprint, so a drop here is permanent).
  /** Species / non-baseline anatomy / non-human features ("futanari",
   *  "winged angel", "anthro fox"). Absent for an ordinary human. */
  form: z.string().trim().max(80).optional(),
  /** Apparent age in words, ALWAYS an adult ("late twenties") — enforced by
   *  the code-side floor in visualIdentitySchema, not only by the template. */
  age_look: phrase(60),
  // These are DB safety ceilings, not copy limits — the template asks for the
  // real length. Every one below was measured too tight at least once: a cap
  // the model overran by a few characters failed the WHOLE blueprint and sent a
  // good object to the (slower) fallback model. `eyes` went 40→60 on
  // 2026-09-06 ("pale, wind-chapped, freckled across the nose"), `build` 100→160
  // on 2026-09-07 (a 116-char figure clause), and on 2026-09-26 `skin` at 60
  // failed 4 blueprints in a week at 61–71 chars ("fair, flushed pink from
  // heat, light freckles across shoulders"). Widened as a set, ~2× the longest
  // phrase seen, so the next field doesn't have to fail first.
  /** Colour + length + texture in one phrase ("long wavy auburn hair"). */
  hair: phrase(120),
  eyes: phrase(120),
  skin: phrase(120),
  /** Body type/height; the figure in plain words at sensual/explicit register,
   *  neutral at wholesome (the register rule lives in the blueprint template). */
  build: phrase(240),
  /** 0–3 distinguishing marks or FIXED accessories ("scar over left eyebrow"). */
  marks: z.array(phrase(120)).max(3),
  /** DEFAULT wardrobe — the one field the studio varies freely per image. */
  outfit: phrase(200),
};

/** The pinned record — every stored/blueprinted identity parses through THIS,
 *  so the adult floor holds on `age_look`/`form` wherever a record is read. */
export const visualIdentitySchema = z.object({ ...identityShape, form: adultForm.optional(), age_look: adultAge });
export type VisualIdentity = z.infer<typeof visualIdentitySchema>;

// ── `form` recovery ──────────────────────────────────────────────────────────
// Measured 2026-09-07 over 17 built characters: `presence.body` carried the
// trait 14/17, `visual.form` only 6/17, and `form` was NEVER set without `body`
// also being set. So `body` is the reliable channel and `form` is a lossy copy
// of it — and only `form` reaches an image. These markers are the seam that
// recovers one from the other, and they are also what `npm run audit:form`
// censuses, so they live here (pure + client-safe) and have exactly ONE
// definition.
// ponytail: a lexical list, deliberately over-inclusive — it decides whether to
// COPY a fact the model already wrote, never whether to invent one, so a false
// positive costs a redundant tag and a false negative costs what we have today.
// The upgrade path is a classifier, not a longer list.
export const NON_BASELINE_BODY_MARKERS = [
  "futa", "futanari", "dickgirl", "hermaphrodite", "intersex",
  "angel", "demon", "devil", "succubus", "incubus", "vampire", "werewolf",
  "elf", "orc", "dragon", "naga", "mermaid", "siren", "fairy", "fae",
  "anthro", "furry", "catgirl", "nekomimi", "kitsune", "foxgirl", "wolf girl",
  "android", "robot", "cyborg", "alien", "ghost", "spirit", "goddess",
  "monster", "slime", "harpy", "centaur", "minotaur",
  "cock", "penis", "horns", "wings", "tail",
] as const;

/** The first marker `text` mentions, or null. Word-boundary matched so "tail"
 *  does not fire on "detail" and "fae" not on "fae" inside "surface". */
export function detectBodyForm(text: string): string | null {
  const t = text.toLowerCase();
  for (const m of NON_BASELINE_BODY_MARKERS) {
    if (new RegExp(`\\b${m.replace(/\s/g, "\\s+")}\\b`).test(t)) return m;
  }
  return null;
}

/** A studio trait-change proposal: any subset of the traits. STRICT so a
 *  hallucinated key (`gender`, `pose`) is rejected, never silently dropped.
 *  WITHOUT the adult floor on purpose: this is the `studio_turn` OUTPUT
 *  contract, and a floor here would fail the whole paid turn (retries, then
 *  `assistant_failed`). The floor bites where the patch is MERGED into the
 *  record (`studio/turns.ts` parses the merge with visualIdentitySchema), which
 *  drops the patch and keeps the reply honest. */
export const visualIdentityPatchSchema = z.object(identityShape).partial().strict();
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

/** The server-side anchor for a HUMAN-TYPED prompt (audit CH-A1: chat image
 *  mode + the avatar modal, where the count/gender/adult opening used to be a
 *  wand suggestion the user could delete). The full `subjectTag` when the
 *  pronouns name a gender; when they do not (a hand-made or imported card with
 *  no `identity.pronouns`, every persona) only the adult half — the genderless
 *  default carries a count tag (`1person`) that would fight the count the wand
 *  infers from the description (`1girl`), and two count tags is how a
 *  checkpoint draws two people. The wand/user keep the gender; the platform
 *  owns "adult". */
export function subjectAnchor(pronouns: string, format: PromptFormat): string {
  const tag = subjectTag(pronouns, format);
  return tag === subjectTag("", format) ? "adult" : tag;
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
  // `form` sits in slot 2 — the highest-weight position the anchor does not own,
  // and the one booru itself uses ("1girl, futanari, …"). Filtered, not joined
  // blind: an ordinary human leaves it absent and must not emit an empty tag.
  return [subjectTag(pronouns, format), v.form, v.age_look, v.hair, v.eyes, v.skin, v.build, ...v.marks, ...outfit]
    .filter((t): t is string => Boolean(t && t.trim()))
    .join(", ");
}

/** Identity first, scene second — the checkpoint reads the opening tokens as
 *  the subject. Booru joins with a comma; prose with a sentence break. */
export function composeImagePrompt(identity: string, scene: string, format: PromptFormat): string {
  let s = scene.trim();
  // A scene that already OPENS on this identity (the wand is told the same
  // subject rule the anchor enforces) is not repeated. Whole-tag only: "adult"
  // must not eat the front of "adult woman, …".
  if (s.toLowerCase().startsWith(identity.toLowerCase()) && /^\s*(?:[,.]|$)/.test(s.slice(identity.length))) {
    s = s.slice(identity.length).replace(/^[\s,.]+/, "");
  }
  if (!s) return identity;
  return format === "booru" ? `${identity}, ${s}` : `${identity.replace(/[.\s]+$/, "")}. ${s}`;
}
