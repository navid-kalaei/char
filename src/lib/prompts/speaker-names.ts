// The ONE place that decides what the model calls the two speakers. Pure leaf —
// imports nothing, so both server pages and client components ("use client")
// can use it. Partners `./templating`, which does the actual substitution.
//
// Why this exists: the name resolved here is not merely cosmetic. It is stated
// to the model verbatim by `buildStyleGuard` ("The user's name is X … Never
// narrate X's actions or speech") and it becomes a stop string. The old
// hand-copied `?? "User"` fallback therefore told the model the player was
// literally named "User", and the character addressed them that way in every
// reply. The literal was duplicated at ~10 sites with three different spellings
// ("User", "You", "you"), so the prompt and the UI disagreed about the same
// message. One function, one chain.

/** Last resort: the user has neither a persona nor a usable display name. */
export const FALLBACK_USER_NAME = "you";

/**
 * The speaker label frozen into an ANONYMOUS published story when no persona
 * is active. Deliberately not `resolveUserName`: that chain reaches the
 * account's first name, and an anonymous story must never carry it (ToS §5 —
 * anonymous hides the publisher from the public). Capitalised because it is a
 * public transcript label, not a prompt token.
 */
export const ANONYMOUS_SPEAKER = "You";

/**
 * The name `{{user}}` expands to: the active persona, else the first token of
 * the account display name, else `"you"`. **Never** the literal "User".
 *
 * Caveat on the last rung: card prose is written as `{{user}}'s hand`, which
 * with `"you"` renders "you's hand". That rung is effectively unreachable —
 * `user.name` is NOT NULL (src/db/schema/auth.ts) and collected at onboarding —
 * and when it IS hit, `buildStyleGuard` switches to second person rather than
 * asserting a name, so the model is never told the player is called "you".
 */
export function resolveUserName(
  personaName?: string | null,
  accountName?: string | null,
): string {
  const persona = personaName?.trim();
  if (persona) return persona;
  const first = accountName?.trim().split(/\s+/)[0];
  return first || FALLBACK_USER_NAME;
}

/**
 * What people actually call the character in dialogue — the first token of the
 * card name. `{{char}}` itself stays the FULL name (SillyTavern card spec, and
 * what imported cards expect); this is only fed to the style guard so the model
 * knows the short form to use in speech.
 */
export function shortCharName(charName: string): string {
  const trimmed = charName.trim();
  return trimmed.split(/\s+/)[0] || trimmed;
}
