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

// The ceiling on a single at-depth prompt SOURCE — the four fields injected
// verbatim at a fixed depth: a persona description, the author's note, a
// character's note (card depth prompt), and a lorebook entry body. In CHARACTERS.
//
// §11.3 CLAMPS these to the live model's budget at compose time
// (truncate-not-drop), but nothing stopped a user AUTHORING one arbitrarily
// large — and they got no feedback when they did. This is that authoring guard:
// ONE shared ceiling so the four boundaries can't drift apart (fragility rule 3).
//
// Like MAX_MESSAGE_CHARS it is a GUARD-RAIL against pathological input, NOT a
// product limit — so it sits comfortably ABOVE what the largest catalog context
// window can absorb: the biggest branded window is 131,072 tokens ≈ 524k chars
// (~4 chars/token), so a legitimate power user on a 131k model is never blocked
// by it. "Does this input fit THIS model?" stays a separate, per-turn question
// answered by the composer's clamp — the two do not substitute for each other.
// A drift-guard test pins that this stays above a real window's char-equivalent.
export const MAX_DEPTH_SOURCE_CHARS = 1_000_000;

/**
 * User-facing over-cap message for a named at-depth field. Single-sourced so the
 * API's 400 body and any client-side character counter quote the same number.
 */
export function depthSourceTooLong(label: string): string {
  return `${label} is too long — keep it under ${MAX_DEPTH_SOURCE_CHARS.toLocaleString(
    "en-US"
  )} characters.`;
}
