// The message `role` has TWO distinct vocabularies, and conflating them is a
// latent trap (Tier-1 #4 in docs/archive/code-quality/code-fragility-audit.md):
//
//   • StoredRole — how a chat message's author is PERSISTED. Char stores replies
//     as "character", not "assistant" (the card, not the wire protocol, is the
//     source of truth for who spoke).
//   • WireRole  — the role the MODEL actually receives on the wire
//     ("system" | "user" | "assistant"), i.e. the OpenAI-compatible chat vocab.
//
// The ONE bridge between them is `toWireRole`. Route every storage→wire
// conversion through it so that adding a third stored role becomes a COMPILE
// error (the exhaustive switch stops narrowing to `never`) instead of a silent
// mislabel — the old `m.role === "character" ? "assistant" : "user"` ternary
// turned any non-"character" role into "user" with zero type feedback.
//
// This is NOT the auth/admin `role` (`user.role === "admin"`) — a completely
// separate vocabulary handled by isActiveAdmin()/requireAdmin (Tier-6 #19).

import { assertNever } from "@/lib/utils";

/** How a chat message author is persisted (see `ChatMessage.role`). The array
 *  is the runtime source (the `published_chat_message` role CHECK derives from
 *  it); the type is the compile-time one — one list, rule 5. */
export const STORED_ROLES = ["user", "character"] as const;
export type StoredRole = (typeof STORED_ROLES)[number];

/** The role the model receives on the wire (OpenAI-compatible chat vocab). */
export type WireRole = "system" | "user" | "assistant";

/**
 * The single storage→wire bridge. Exhaustive by construction: a new
 * `StoredRole` variant that isn't handled here fails `npx tsc --noEmit` at the
 * `assertNever(r)` line, rather than silently collapsing to "user".
 */
export function toWireRole(r: StoredRole): WireRole {
  switch (r) {
    case "user":
      return "user";
    case "character":
      return "assistant";
    default:
      return assertNever(r);
  }
}
