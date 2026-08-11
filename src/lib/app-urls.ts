/**
 * Private-surface URL builders — the ONE place a signed-in app path is spelled
 * (fragility rule 3), the twin of `community/urls.ts` for the public layer.
 * Every ref here MUST be the row's humane SHORT id (short-id.ts): it is the
 * only form the pages resolve — a UUID builds a URL that 404s (legacy URLs
 * retired by owner decision, 2026-08-03). Callers holding only an internal id
 * get the ref from the domain reads (`Character.shortId`, `ChatSession.shortId`,
 * `getLineage`, …), never by passing the id through.
 *
 * Pure + client-safe (no server imports): pages, client components and tests
 * all import the same builder.
 */

/** The chat room: /chat/[characterRef] (active chat) or /chat/[..]/[chatRef]. */
export function chatUrl(characterRef: string, chatRef?: string): string {
  const base = `/chat/${encodeURIComponent(characterRef)}`;
  return chatRef ? `${base}/${encodeURIComponent(chatRef)}` : base;
}

/** The chat-driven image Studio: /studio/[characterRef] (resumes the active
 *  session) or /studio/[..]/[sessionRef]. */
export function studioUrl(characterRef?: string, sessionRef?: string): string {
  if (!characterRef) return "/studio";
  const base = `/studio/${encodeURIComponent(characterRef)}`;
  return sessionRef ? `${base}/${encodeURIComponent(sessionRef)}` : base;
}

export type CharacterSubpage = "edit" | "images" | "lore";

/** A character's private pages — there is no bare /characters/[id] page. */
export function characterEditorUrl(ref: string, sub: CharacterSubpage = "edit"): string {
  return `/characters/${encodeURIComponent(ref)}/${sub}`;
}

export function personaEditorUrl(ref: string): string {
  return `/personas/${encodeURIComponent(ref)}`;
}

export function lorebookEditorUrl(ref: string): string {
  return `/lorebooks/${encodeURIComponent(ref)}`;
}
