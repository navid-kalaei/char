// The ceiling on a single stored message body, in CHARACTERS. A leaf module
// (imports nothing) so every boundary that stores or accepts message prose can
// share one number — fragility rule 3: single-source constants, import, never
// copy.
//
// This value already existed twice, as hand-kept twins: card-sanitizer.ts's
// MAX_LONG_TEXT and chat-import/limits.ts's MAX_CONTENT_CHARS ("matching the card
// sanitizer's MAX_LONG_TEXT" — a comment is not a guard). Both now derive from
// here, as does the live chat path, which had no cap at all (§11.21).
//
// It is a GUARD-RAIL against pathological input, not a product limit: 100k
// characters is far more prose than any model's context window can absorb, so a
// legitimate user never meets it. "Does this fit THIS model?" is a different
// question, answered per-turn by the composer's budget clamps — the two do not
// substitute for each other.
export const MAX_MESSAGE_CHARS = 100_000;
