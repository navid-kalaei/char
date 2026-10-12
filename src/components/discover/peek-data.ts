// Server-safe builder for the character peek dialog's data (no "use client" —
// pages call this while shaping card props).

import type { Character } from "@/lib/characters/characters";
import { displayTags } from "@/lib/community/tags";
import { applyTemplating } from "@/lib/prompts/templating";
import type { CharacterPeekData } from "./character-peek";
import type { OriginIdea } from "@/lib/characters/creator-store";

/**
 * Shape a full Character into the peek dialog's payload: prose fields templated
 * for display, plus the chip row.
 *
 * Traits and tags are carried SEPARATELY since slice 6c: a tag is a doorway to
 * `/t/[tag]` and a trait is prose the summariser invented, so merging them into
 * one list would either make traits into dead links or leave tags unclickable.
 * Tags are deduped against the traits, keeping the pre-6c "one chip per idea"
 * behaviour, and stoplisted platform noise is dropped rather than linked.
 */
export function buildCharacterPeek(
  c: Character,
  userName: string,
  opts: { saved: boolean; href: string; origin?: OriginIdea | null }
): CharacterPeekData {
  const tmpl = (s: string | undefined) => applyTemplating(s, c.name, userName);
  return {
    name: c.name,
    characterRef: c.id,
    avatarPath: c.avatarPath,
    traits: c.summary.traits,
    tags: displayTags(c.tags).filter((t) => !c.summary.traits.includes(t)),
    description: tmpl(c.description),
    personality: tmpl(c.personality),
    scenario: tmpl(c.scenario),
    ...(c.desire ? { desire: c.desire } : {}),
    saved: opts.saved,
    href: opts.href,
    // The sentence is templated like the prose above it: a born character
    // resolves {{char}} too (the creator pages keep it literal only because
    // there is no character yet).
    ...(opts.origin ? { origin: { ideaRef: opts.origin.ideaRef, text: tmpl(opts.origin.text) } } : {}),
  };
}
