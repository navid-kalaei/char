// The studio composer's fallback suggestion chips (shown when the assistant
// hasn't offered its own). The texts land in the input verbatim, so they're
// written as real prompts a person would type — not UI labels. Sampled
// server-side (load-studio.ts, studio/(index)/page.tsx) so SSR and hydration agree, and
// SEEDED by the caller (a stable key + the display-clock day) so the same page
// renders the same chips all day — a per-request Math.random made the studio
// unscreenshottable (visual-regression.md §5).

/** Weight = relative frequency: an entry with weight 4 appears ~4× as often
 *  as one with weight 1. Ordering doesn't matter. `opener` marks a prompt that
 *  stands on its own — the studio HOME's starters open a fresh session, where
 *  "same vibe, but…" has no image to refer back to. */
const WEIGHTED_CHIPS: ReadonlyArray<{ text: string; weight: number; opener?: true }> = [
  { text: "same vibe, but change the outfit to something more casual", weight: 4 },
  { text: "a close-up portrait with soft warm lighting", weight: 3, opener: true },
  { text: "put them somewhere new, like a city street at night", weight: 3 },
  { text: "same look but at the beach around sunset", weight: 2 },
  { text: "a full-body shot in a fancy evening outfit", weight: 2, opener: true },
  { text: "make it moodier, dramatic lighting and shadows", weight: 2 },
  { text: "cozy indoor scene, reading by a rainy window", weight: 1, opener: true },
  { text: "walking with an umbrella in the rain, cinematic feel", weight: 1, opener: true },
  { text: "in a misty forest with soft morning light", weight: 1, opener: true },
  { text: "a winter scene with snow falling, wrapped in a warm scarf", weight: 1, opener: true },
];

export const SUGGESTION_CHIP_COUNT = 2;
/** The home's "Try with <name>" line: two starters under the search box (three
 *  pill chips wrapped to three rows and outweighed the search itself). */
export const STARTER_PROMPT_COUNT = 2;

/** Weighted sample WITHOUT replacement — never two copies of one chip. */
export function sampleSuggestionChips(count = SUGGESTION_CHIP_COUNT, rand: () => number = Math.random): string[] {
  return sample(WEIGHTED_CHIPS, count, rand);
}

/** Openers only — a fresh session has nothing for "same look but…" to mean. */
export function sampleStarterPrompts(count = STARTER_PROMPT_COUNT, rand: () => number = Math.random): string[] {
  return sample(
    WEIGHTED_CHIPS.filter((c) => c.opener),
    count,
    rand,
  );
}

/** A deterministic [0, 1) stream from a string key: FNV-1a (32-bit) seeds
 *  mulberry32. Client-safe (no node crypto) — the composer imports this module.
 *  Not for anything security-relevant; it only picks which chips show. */
export function seededRandom(key: string): () => number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sample(
  from: ReadonlyArray<{ text: string; weight: number }>,
  count: number,
  rand: () => number,
): string[] {
  const pool = [...from];
  const picked: string[] = [];
  while (picked.length < count && pool.length > 0) {
    const total = pool.reduce((sum, c) => sum + c.weight, 0);
    let r = rand() * total;
    let idx = pool.length - 1; // float-edge fallback: the last entry
    for (const [i, c] of pool.entries()) {
      r -= c.weight;
      if (r < 0) {
        idx = i;
        break;
      }
    }
    const chosen = pool.splice(idx, 1)[0];
    if (chosen) picked.push(chosen.text);
  }
  return picked;
}
