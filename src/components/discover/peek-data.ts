// Server-safe builder for the character peek dialog's data (no "use client" —
// pages call this while shaping card props).

import type { Character } from "@/lib/characters/characters";
import { applyTemplating } from "@/lib/prompts/templating";
import type { CharacterPeekData } from "./character-peek";

/**
 * Shape a full Character into the peek dialog's payload: prose fields
 * templated for display, traits + tags merged into one deduped chip list.
 */
export function buildCharacterPeek(
  c: Character,
  userName: string,
  opts: { saved: boolean; href: string }
): CharacterPeekData {
  const tmpl = (s: string | undefined) => applyTemplating(s, c.name, userName);
  return {
    name: c.name,
    lineageId: c.id,
    avatarPath: c.avatarPath,
    chips: [...new Set([...c.summary.traits, ...c.tags])],
    description: tmpl(c.description),
    personality: tmpl(c.personality),
    scenario: tmpl(c.scenario),
    saved: opts.saved,
    href: opts.href,
  };
}
