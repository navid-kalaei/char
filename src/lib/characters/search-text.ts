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
export function characterSearchFields(
  c: Pick<Character, "name" | "description" | "personality" | "scenario" | "identity" | "desire" | "tags">,
): string[] {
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
