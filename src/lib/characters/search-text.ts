import type { Character } from "@/lib/characters/characters";

/**
 * The card text a character search reads: name, description, personality,
 * scenario, the identity hook, tags and the desire lists (kinks, turn-ons,
 * turn-offs). Discover matches against this client-side; the /characters
 * library reads the SAME fields in SQL (`matchesSearch`, `library-page.ts`).
 * Prompt plumbing (greetings, example dialogue, system prompt, creator notes)
 * is deliberately out — it matches nearly everything, and on Discover would let
 * a visitor probe text a creator never shows.
 */
export type SearchableCard = Pick<
  Character,
  "name" | "description" | "personality" | "scenario" | "identity" | "desire" | "tags"
>;

export function characterSearchFields(c: SearchableCard): string[] {
  return [
    c.name,
    c.description,
    c.personality ?? "",
    c.scenario ?? "",
    c.identity?.hook ?? "",
    ...c.tags,
    ...(c.desire?.kinks ?? []),
    ...(c.desire?.turnOns ?? []),
    ...(c.desire?.turnOffs ?? []),
  ];
}

/** The lower-cased haystack `matchesAllTerms` reads: the fields above plus a
 *  surface's extras (a creator's `@handle`). Built ONCE per row on the server
 *  and shipped as `searchText` — the studio's three searches read it. */
export function characterSearchText(c: SearchableCard, extra: readonly string[] = []): string {
  return [...characterSearchFields(c), ...extra].join(" ").toLowerCase();
}
