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

// "images" was retired with the form-based image page (2026-08-17) — image
// generation lives in the Studio (studioUrl); the old route is gone and 404s.
export type CharacterSubpage = "edit" | "lore";

/** A character's private pages — there is no bare /characters/[id] page. */
export function characterEditorUrl(ref: string, sub: CharacterSubpage = "edit"): string {
  return `/characters/${encodeURIComponent(ref)}/${sub}`;
}

/**
 * A character's avatar bytes: `/api/avatar/[cardId]`.
 *
 * The ONE exception to this file's short-id rule, and deliberately so — the
 * route reads the CARD (avatars are part of the card hash, so each version has
 * its own), never the lineage. Callers pass `character_lineage.current_card_id`.
 *
 * This literal had been retyped at four call sites, each with a comment saying
 * it was "the shape characters.ts emits" — which is how the creator's cast cells
 * ended up serving avatars through `/img/<hash>` instead. That route is the
 * GENERATED-IMAGE gate: it only serves hashes with a live `generated_image` row,
 * so every uploaded, imported, or since-deleted avatar 404s into a broken
 * thumbnail. Anything rendering a character's avatar uses this.
 */
export function characterAvatarUrl(cardId: string): string {
  return `/api/avatar/${encodeURIComponent(cardId)}`;
}

// ── The character creator (idea → nominees → cast → member sheet) ────────────
// The URL tree mirrors the domain tree: an idea owns its cast, a cast member
// owns its sheet. `ideaRef` = creator_idea.short_id, `memberRef` =
// creator_cast_member.short_id. The character's own ref only appears once the
// member is READY (born) — via chatUrl/characterEditorUrl, never here.

/** The ideas index — the "Your ideas" shelf. */
export function creatorIdeasUrl(): string {
  return "/characters/ideas";
}

/** One idea: its nominees, deal / pick / build. */
export function creatorIdeaUrl(ideaRef: string): string {
  return `/characters/ideas/${encodeURIComponent(ideaRef)}`;
}

/** The idea's cast — every member, watch & finish. */
export function creatorIdeaCastUrl(ideaRef: string): string {
  return `${creatorIdeaUrl(ideaRef)}/cast`;
}

/** One cast member's sheet (the workbench). */
export function castMemberUrl(ideaRef: string, memberRef: string): string {
  return `${creatorIdeaCastUrl(ideaRef)}/${encodeURIComponent(memberRef)}`;
}

export function personaEditorUrl(ref: string): string {
  return `/personas/${encodeURIComponent(ref)}`;
}

export function lorebookEditorUrl(ref: string): string {
  return `/lorebooks/${encodeURIComponent(ref)}`;
}
