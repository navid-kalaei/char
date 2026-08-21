/**
 * The clone-to-edit arrival note's one-shot handoff.
 *
 * "Make a copy to edit" forks a public character and lands the user on the new
 * private copy's editor, where a banner explains that edits never touch the
 * original. That banner used to ride `?copied=1` — a behavior flag in a URL that
 * is not a mutation's, reachable only by internal navigation, never bookmarked
 * and never shared (UI URL scheme §8.8), so §11.10 deletes it from the URL.
 *
 * `sessionStorage` carries it instead: the copy flow writes the new character's
 * ref, the editor reads it once and clears it, so re-opening the same editor
 * later is clean. Both sides go through this module so the key is spelled once
 * (fragility rule 3).
 */
export const COPIED_TO_EDIT_KEY = "char:copied-to-edit";

/**
 * True exactly once, for the ref the copy flow just created. Reading CLEARS the
 * flag — the note is about the arrival, not about the character.
 *
 * Every access is guarded: `sessionStorage` throws outright in some contexts
 * (private windows, blocked site data), and this is a nicety that must never
 * take the editor down with it.
 */
export function takeCopiedToEdit(ref: string): boolean {
  try {
    const stored = sessionStorage.getItem(COPIED_TO_EDIT_KEY);
    if (stored !== ref) return false;
    sessionStorage.removeItem(COPIED_TO_EDIT_KEY);
    return true;
  } catch {
    return false;
  }
}
