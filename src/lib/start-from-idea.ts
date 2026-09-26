/**
 * "Start from this idea" (a public character page → Spark) — the one-shot
 * handoff of the sentence.
 *
 * The published origin sentence becomes the VIEWER'S draft in Spark's box,
 * where they can edit it and choose a press — nothing is written on their
 * account until then. The sentence rides `sessionStorage`, not the URL: text is
 * not identity and never belongs in a query (UI URL scheme §11.1/§11.10), and
 * it is reachable only by this internal navigation. Same shape as
 * `copied-to-edit.ts`: both sides go through this module so the key is spelled
 * once (fragility rule 3), and every access is guarded because `sessionStorage`
 * can throw (private windows, blocked site data) — the door must still open,
 * just empty.
 */
export const START_FROM_IDEA_KEY = "char:start-from-idea";

/** Stash the sentence for Spark's next mount. False when storage refused. */
export function stashStartFromIdea(text: string): boolean {
  try {
    sessionStorage.setItem(START_FROM_IDEA_KEY, text);
    return true;
  } catch {
    return false;
  }
}

/** The stashed sentence, exactly once — reading CLEARS it, so a later visit to
 *  Spark starts blank. Null when nothing was stashed or storage is unavailable. */
export function takeStartFromIdea(): string | null {
  try {
    const stored = sessionStorage.getItem(START_FROM_IDEA_KEY);
    if (stored === null) return null;
    sessionStorage.removeItem(START_FROM_IDEA_KEY);
    return stored;
  } catch {
    return null;
  }
}
