// The suggested character-tag vocabulary: the chip picker's "Popular" row and the
// "Browse all N tags by category" overlay both read from HERE (fragility rule 3 —
// one list, never a second hand-maintained copy that drifts out of agreement).
//
// This is a SUGGESTION set, not a closed one: tags remain optional and users may
// still type their own, so nothing here is a validation boundary. The card payload
// is `tags: string[]` exactly as before — Discover's themed rows and imported
// cards' arbitrary tags keep working untouched.

/** One browsable category of suggested tags. */
export interface TagCategory {
  label: string;
  tags: readonly string[];
}

export const TAG_CATALOG: readonly TagCategory[] = [
  {
    label: "Genre",
    tags: [
      "Fantasy",
      "Sci-fi",
      "Contemporary",
      "Historical",
      "Horror",
      "Noir",
      "Post-apocalyptic",
      "Slice of life",
      "Mystery",
      "Thriller",
      "Western",
      "Mythology",
    ],
  },
  {
    label: "Archetype",
    tags: [
      "Villain",
      "Mentor",
      "Anti-hero",
      "Love interest",
      "Rival",
      "Companion",
      "Trickster",
      "Guardian",
      "Outcast",
      "Leader",
      "Healer",
      "Scholar",
      "Rogue",
      "Innocent",
    ],
  },
  {
    label: "Tone",
    tags: [
      "Dark & gritty",
      "Wholesome",
      "Comedic",
      "Melancholic",
      "Romantic",
      "Suspenseful",
      "Cozy",
      "Epic",
    ],
  },
  {
    label: "Relationship",
    tags: [
      "Enemies to lovers",
      "Slow burn",
      "Found family",
      "Forbidden",
      "Childhood friends",
      "Rivals to allies",
      "Mentor & student",
      "Strangers",
      "Second chance",
      "Unrequited",
      "Partners in crime",
    ],
  },
  {
    label: "Setting",
    tags: [
      "Medieval",
      "Cyberpunk",
      "Small town",
      "Space station",
      "Fantasy kingdom",
      "Modern city",
      "Wasteland",
      "High school",
      "Royal court",
      "Frontier",
    ],
  },
];

/** Every catalog tag, flattened — the count the "Browse all N tags" affordance
 *  advertises is DERIVED from this, never typed as a literal. */
export const ALL_CATALOG_TAGS: readonly string[] = TAG_CATALOG.flatMap((g) => g.tags);

/**
 * The short "Popular" row shown inline on the landing panel. Listed by name for
 * editorial control, but every entry must exist in {@link TAG_CATALOG} — pinned by
 * `tag-catalog.test.ts`, because a popular tag that isn't in the catalog can never
 * be un-picked from the browser overlay.
 *
 * (The source design's own popular row listed "Romance" while its catalog only had
 * "Romantic" — precisely the drift this guard exists to catch.)
 */
export const POPULAR_TAGS: readonly string[] = [
  "Fantasy",
  "Sci-fi",
  "Romantic",
  "Villain",
  "Mentor",
  "Enemies to lovers",
  "Dark & gritty",
  "Wholesome",
];

/** Case-insensitive membership, so a typed "fantasy" matches the catalog's "Fantasy"
 *  instead of creating a near-duplicate chip. */
export function catalogTagFor(input: string): string | undefined {
  const needle = input.trim().toLowerCase();
  return ALL_CATALOG_TAGS.find((t) => t.toLowerCase() === needle);
}

/** Add a tag to a selection, normalising to the catalog's casing and rejecting
 *  blanks + case-insensitive duplicates. Returns the ORIGINAL array when nothing
 *  changed, so callers can skip a no-op state write. */
export function addTag(tags: readonly string[], input: string): string[] {
  const trimmed = input.trim();
  if (!trimmed) return tags as string[];
  const normalized = catalogTagFor(trimmed) ?? trimmed;
  const exists = tags.some((t) => t.toLowerCase() === normalized.toLowerCase());
  return exists ? (tags as string[]) : [...tags, normalized];
}
