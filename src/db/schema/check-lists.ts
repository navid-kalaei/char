// SQL literal lists for CHECK constraints, DERIVED from the closed unions in
// `src/lib/community/types.ts` (fragility rule 3/5: one list, never two). Lives
// in its own leaf module because slice 5a made `character.ts` need the same two
// lists `community.ts` already had — a second hand-written copy of
// `'author', 'moderation', 'account'` is exactly the drift this guards against.

import { IMAGE_SCREEN_VERDICTS, REMOVAL_KINDS } from "../../lib/community/types";

/** `["a","b"]` → `'a', 'b'` — for `sql.raw(\`col IN (${…})\`)`. */
export const sqlList = (values: readonly string[]): string =>
  values.map((v) => `'${v}'`).join(", ");

/** The §5 tombstone reasons every `published_*` table's CHECK allows. */
export const REMOVAL_KIND_LIST = sqlList(REMOVAL_KINDS);

/**
 * What a published row may STORE as a screen verdict: allow|flag. `refuse`
 * blocks the publish entirely, so it can never reach a row — "flag" is the
 * §10.1 allow-and-flag trail the slice-7 queue reads.
 */
export const STORED_VERDICT_LIST = sqlList(IMAGE_SCREEN_VERDICTS.filter((v) => v !== "refuse"));
