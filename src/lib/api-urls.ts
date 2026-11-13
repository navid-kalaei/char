/**
 * API path builders — the ONE place an `/api/…` path is spelled (fragility rule
 * 3), and the third member of the URL-builder family beside `app-urls.ts`
 * (private pages) and `community/urls.ts` (public pages).
 *
 * It exists because API paths were the last URLs still retyped at every call
 * site: 225 hand-spelled literals across 100+ files, against 123 route files. A
 * route rename was therefore a call-site hunt, and `test:community-urls` — which
 * already fails a hand-built page path — could not see any of it. Now a rename
 * is an edit HERE plus the route-file move, and the guard fails a stray literal.
 *
 * Two conventions, both inherited from the sibling modules:
 *
 *  • **Pure and client-safe.** No server imports: 96 of the 132 calling files are
 *    `"use client"`, and a value exported from a `"use client"` module is a
 *    client *reference* that throws when a server page calls it (the trap that
 *    silently emptied `/u/[handle]`). Everything here is a plain module.
 *  • **Paths, not queries.** `encodeURIComponent` on every interpolated segment;
 *    filter/pagination params stay at the call site (built with
 *    `lib/url-params.ts`), because they vary per caller while the path does not.
 *    The exceptions are params that are part of the URL's *contract* rather than
 *    a caller's choice — the byte routes' `?v=` cache-buster, `?stream=1`.
 *
 * Ids are whatever the route takes TODAY. The A2 cutover (uuid → short across
 * every client-visible ref) lands per family in the commits after this one; that
 * is a change to the resolvers behind these paths, not to the paths themselves.
 */

// Both client-safe: `url-params` and `avatar-sizes` are pure modules.
import type { AvatarSize } from "@/lib/images/avatar-sizes";
import { withParam } from "@/lib/url-params";

// ── billing / usage / promo / tokens ─────────────────────────────────────────

export const BILLING_BALANCE_API = "/api/billing/balance";
export const BILLING_PAYMENT_METHODS_API = "/api/billing/payment-methods";
export const BILLING_LEDGER_API = "/api/billing/ledger";
/** Top-ups are a collection: POST one (§10 A5 — `create` was a verb in the
 *  path), and the in-sheet Payment Element variant is its own sub-resource. */
export const BILLING_TOPUPS_API = "/api/billing/topups";
export const BILLING_TOPUP_INTENT_API = "/api/billing/topups/intent";
/** Per-user spend rollup (daily series + category breakdown) and its per-day
 *  drill-down; money-in history (credits/refunds + recent top-up attempts).
 *  Filters (`days`, `day`, `category`, paging) stay at the call site (§10 A6). */
export const BILLING_SPEND_API = "/api/billing/spend";
export const BILLING_SPEND_EVENTS_API = "/api/billing/spend/events";
export const BILLING_PAYMENTS_API = "/api/billing/payments";
export const USAGE_API = "/api/usage";
export const PROMO_OFFERS_API = "/api/promo/offers";
/** The caller's own promo grants — a plural noun, not a possessive (§10 A3);
 *  "whose" is the session, never a path segment. */
export const PROMO_GRANTS_API = "/api/promo/grants";
export const PROMO_REDEEM_API = "/api/promo/redeem";
export const TOKENS_API = "/api/tokens";
export const TOKENS_CONTEXT_API = "/api/tokens/context";

// ── characters (private library) ─────────────────────────────────────────────

/** The collection. POST creates a character (was `characters/create` — §10 A5:
 *  creation is a POST to the collection, never a `create` verb in the path). */
export const CHARACTERS_API = "/api/characters";

/** The studio picker's own characters (`?shape=studio`), searched, ordered and
 *  paged in SQL by the library's query (page 0; `usePagedQuery` adds the
 *  offset). The default `studio` order is left out, so one view is one key. */
export function studioPickerCharactersApi(view: { q: string; sort?: string }): string {
  const params = new URLSearchParams({ shape: "studio" });
  if (view.q) params.set("q", view.q);
  if (view.sort !== undefined && view.sort !== "studio") params.set("sort", view.sort);
  return `${CHARACTERS_API}?${params.toString()}`;
}

/** One character by its humane SHORT ref — the same ref its page URL carries.
 *  PUT replaces the whole card; PATCH does the narrow edits (archive, rename);
 *  DELETE removes it, with `?keep=chats` to spare its conversations. */
export function characterApi(ref: string): string {
  return `${CHARACTERS_API}/${encodeURIComponent(ref)}`;
}

/** POST — the one-click portrait: a prompt written from the card, rendered on
 *  the default model, screened, and set as the portrait, all server-side (the
 *  §10.2 gate's way through — no prompt ever crosses the client). */
export function characterPortraitApi(ref: string): string {
  return `${characterApi(ref)}/portrait`;
}

/** Its revision history: GET / POST (save) / PATCH (revert). */
export function characterHistoryApi(ref: string): string {
  return `${characterApi(ref)}/history`;
}

/** Its lorebook bindings. */
export function characterLorebooksApi(ref: string): string {
  return `${characterApi(ref)}/lorebooks`;
}

/** GET — the peek dialog's payload (`CharacterPeekData`), for a surface that
 *  lists chats rather than characters and so can't carry it on every row. */
export function characterPeekApi(ref: string): string {
  return `${characterApi(ref)}/peek`;
}

/** A character's chats — the per-character collection, correctly nested under
 *  its owner (was `/api/chats/[characterId]`, a character-keyed path squatting
 *  the chats namespace). GET lists, POST starts/activates one. */
export function characterChatsApi(lineageRef: string): string {
  return `${characterApi(lineageRef)}/chats`;
}

// ── avatar bytes ─────────────────────────────────────────────────────────────
// Content-addressed byte routes (§10.9): the CARD hash, never a lineage ref —
// an avatar is part of the card, so each version has its own.

/**
 * A character's avatar bytes, signed-in.
 *
 * Moved here from `app-urls.ts`, where it was documented as that file's one
 * exception to the short-id rule. Callers pass `character_lineage.current_card_id`.
 * This literal had been retyped at four call sites, each with a comment saying it
 * was "the shape characters.ts emits" — which is how the creator's cast cells
 * ended up serving avatars through `/img/<hash>` instead. That route is the
 * GENERATED-IMAGE gate: it only serves hashes with a live `generated_image` row,
 * so every uploaded, imported, or since-deleted avatar 404s into a broken
 * thumbnail. Anything rendering a character's avatar uses this.
 */
export function characterAvatarUrl(cardId: string, size?: AvatarSize): string {
  return sized(`/api/avatars/${encodeURIComponent(cardId)}`, size);
}

/** The same bytes on the PUBLIC pages — its own proxy-public prefix, which is
 *  what lets `proxy.ts` allowlist it without allowlisting the signed-in one. */
export function publicAvatarApi(cardId: string, size?: AvatarSize): string {
  return sized(`/api/public-avatars/${encodeURIComponent(cardId)}`, size);
}

/** The ONE name of the avatar routes' size param: `?s=160|400|1200` selects a WebP
 *  derivative (image-derivatives-webp-2026-10-18.md §3.2); absent = the master. */
export const AVATAR_SIZE_PARAM = "s";

/** A sized variant of an avatar URL a consumer already holds.
 *
 *  THE tier convention (image-derivatives-prompts-2026-10-18.md Prompt 4): every
 *  wire shape — `Character.avatarPath`, `ChatRow.characterAvatar`, the Discover /
 *  library / studio-picker rows, `imageUrl` on an inbox or favorites row —
 *  carries the MASTER URL, and the component that renders the box applies the
 *  tier (`avatarSized(path, AVATAR_PEEK_WIDTH)` for a 16–80 css px peek,
 *  `AVATAR_TILE_WIDTH` for a card/tile ≤ ~300 css px; an open view, a hero,
 *  the editor preview, downloads, email, OG and the publish screen stay on the
 *  bare master). The server never ships a sized field, so a shape is never
 *  wrong for the second box it ends up in, and a component that feeds one URL
 *  to a thumb AND a lightbox takes two props (`CharacterPortrait.lightboxSrc`).
 *  A builder with a `size` argument (`characterAvatarUrl`, `publicAvatarApi`)
 *  is the same rule for a render site that builds the URL from a cardId. */
export function avatarSized(path: string, size: AvatarSize): string {
  return withParam(path, AVATAR_SIZE_PARAM, String(size));
}

function sized(path: string, size: AvatarSize | undefined): string {
  return size === undefined ? path : avatarSized(path, size);
}

/** A published persona version's avatar (public): persona short id + version seq. */
export function publicPersonaAvatarApi(publicId: string, seq: number | string): string {
  return `/api/public-avatars/personas/${encodeURIComponent(publicId)}/${encodeURIComponent(String(seq))}`;
}

// ── creator ideas ────────────────────────────────────────────────────────────
// The tree mirrors the domain tree: an idea owns its cast, a member owns its
// sheet. Refs are `creator_idea.short_id` / `creator_cast_member.short_id`.

/** A root namespace, not a child of `/api/characters` — an idea is not a
 *  character, and `ideas` was a pseudo-id polluting that collection. Mirrors the
 *  page move (`/characters/ideas` → `/ideas`, ui §13). */
export const IDEAS_API = "/api/ideas";

/** /ideas, one page at a time (`?sort=&q=&offset=`). A static segment beside
 *  `[ideaRef]`: a ref is 12 chars (`short-id.ts`), so it can never be "library". */
export const IDEAS_LIBRARY_API = `${IDEAS_API}/library`;

export function ideaApi(ideaRef: string): string {
  return `${IDEAS_API}/${encodeURIComponent(ideaRef)}`;
}

/** The cast page's idea read: the same payload, and the server stamps every
 *  draft member under the idea as WATCHED (suppresses `build_ready` — the card
 *  flipping on screen is the notification). A distinct SWR key on purpose: the
 *  idea page and the sheet's sibling read must not watch. */
export const IDEA_WATCH_PARAM = "watch";

export function ideaWatchApi(ideaRef: string): string {
  return `${ideaApi(ideaRef)}?${IDEA_WATCH_PARAM}=1`;
}

export function ideaDealApi(ideaRef: string): string {
  return `${ideaApi(ideaRef)}/deal`;
}

export function ideaCastApi(ideaRef: string): string {
  return `${ideaApi(ideaRef)}/cast`;
}

export function castMemberApi(ideaRef: string, memberRef: string): string {
  return `${ideaCastApi(ideaRef)}/${encodeURIComponent(memberRef)}`;
}

/** A cast member's sub-resources: the portrait pick, the card, the look, … */
export type CastMemberPart = "avatar" | "card" | "look" | "portrait" | "portraits";

export function castMemberPartApi(ideaRef: string, memberRef: string, part: CastMemberPart): string {
  return `${castMemberApi(ideaRef, memberRef)}/${part}`;
}

/** One build section's recovery actions. `key` is a reroll-section enum value. */
export type SectionAction = "reroll" | "restore" | "retry";

export function castSectionApi(
  ideaRef: string,
  memberRef: string,
  key: string,
  action: SectionAction,
): string {
  return `${castMemberApi(ideaRef, memberRef)}/sections/${encodeURIComponent(key)}/${action}`;
}

/** Skip one dealt nominee (kept as pick-rate data, not deleted). */
export function suggestionSkipApi(ideaRef: string, suggestionId: string): string {
  return `${ideaApi(ideaRef)}/suggestions/${encodeURIComponent(suggestionId)}/skip`;
}

// ── chats ────────────────────────────────────────────────────────────────────
// ONE route family per resource (§10 A3). Chats used to be addressed four ways —
// `/api/chat` (the completion), `/api/chats/[characterId]` (a per-character
// collection squatting this namespace), `/api/chat-sessions/[chatId]` (the
// resource itself) and `/api/chats/import`. Now `/api/chats/[id]` IS the chat,
// its collection nests under the character, and the completion is a message
// posted into one chat.
//
// `ref` is the chat's humane SHORT id — the same one `/chats/<c>/<t>` carries.

/** `GET` = one page of the /chats list (`?view=&sort=&time=&q=&offset=`). */
export const CHATS_API = "/api/chats";
/** `DELETE` = "Clear drafts" over the user's whole history (server-picked ids). */
export const CHAT_DRAFTS_API = `${CHATS_API}/drafts`;

export function chatSessionApi(ref: string): string {
  return `${CHATS_API}/${encodeURIComponent(ref)}`;
}

/** One chat turn: the completion creates a message in THIS chat. The response is
 *  an SSE stream; everything else rides the body. */
export function chatMessagesApi(ref: string): string {
  return `${chatSessionApi(ref)}/messages`;
}

/** A PRIVATE chat's ciphertext append: POST `{ messages }` of `enc:v2:`
 *  envelopes (`PrivateMessagesBodySchema`, lib/chat/private-chat.ts). */
export function privateChatMessagesApi(ref: string): string {
  return `${chatSessionApi(ref)}/private/messages`;
}

/** A PRIVATE chat's prompt budget for the next turn — numbers only, so the
 *  browser can trim the history it sends (`PrivateBudgetSchema`). */
export function privateChatBudgetApi(ref: string): string {
  return `${chatSessionApi(ref)}/private/budget`;
}

/** "Make private" on a NORMAL chat: `GET` = preflight (`MakePrivatePreflightSchema`),
 *  `POST` = finalize after the sealed copy is stored (`MakePrivateBodySchema`). */
export function chatMakePrivateApi(ref: string): string {
  return `${chatSessionApi(ref)}/make-private`;
}

/** "Copy into a normal chat" on a PRIVATE chat: `POST` the decrypted
 *  transcript (`CopyToNormalBodySchema`) → 201 `{ chat }`. */
export function chatCopyToNormalApi(ref: string): string {
  return `${chatSessionApi(ref)}/copy-to-normal`;
}

export function chatExportApi(chatId: string): string {
  return `${chatSessionApi(chatId)}/export`;
}

/** The character's authored lorebooks, as this chat sees them. */
export function chatLoreApi(chatId: string): string {
  return `${chatSessionApi(chatId)}/lore`;
}

/** The dynamic memory tier: GET the grouped view, POST/PATCH one entity. */
export function chatMemoryApi(chatId: string): string {
  return `${chatSessionApi(chatId)}/memory`;
}

export function chatMemoryEntityApi(chatId: string, entityId: string): string {
  return `${chatMemoryApi(chatId)}/${encodeURIComponent(entityId)}`;
}

/** Promote an extracted entity UP to a real character card. */
export function chatMemoryPromoteApi(chatId: string, entityId: string): string {
  return `${chatMemoryEntityApi(chatId, entityId)}/promote`;
}

export function chatMemoryExtractApi(chatId: string): string {
  return `${chatMemoryApi(chatId)}/extract`;
}

export function chatMemorySceneApi(chatId: string): string {
  return `${chatMemoryApi(chatId)}/scene`;
}

/** Backfill the entity store over an existing transcript. Whether a POST resumes
 *  an interrupted run or rebuilds from scratch is a `{ resume }` BODY field now
 *  (§10 A6 / S8) — a flag that changes what the mutation does is payload. */
export function chatMemoryBackfillApi(chatId: string): string {
  return `${chatMemoryApi(chatId)}/backfill`;
}

// ── chat import ──────────────────────────────────────────────────────────────

export const CHAT_IMPORT_ANALYZE_API = "/api/chats/import/analyze";
export const CHAT_IMPORT_COMMIT_API = "/api/chats/import/commit";
/** The importer's two intake doors, under the chats tree with the rest of the
 *  import flow (§10 A3 — one route family per resource). */
export const IMPORT_UPLOAD_API = "/api/chats/import/upload";
export const IMPORT_URL_API = "/api/chats/import/url";

// ── community ────────────────────────────────────────────────────────────────

/** Discover's search + tag filter, paged in SQL over the live catalog —
 *  `?q=&tag=&sort=&offset=`. PUBLIC (src/proxy.ts): the grid it feeds is. */
export const DISCOVER_SEARCH_API = "/api/discover/search";

/** Handle availability + claim. The GET validates a VALUE, not a resource
 *  (§14.7), so the handle rides a query param rather than a path segment. */
export const COMMUNITY_HANDLE_API = "/api/community/handle";

export function handleAvailabilityApi(handle: string): string {
  return `${COMMUNITY_HANDLE_API}?handle=${encodeURIComponent(handle)}`;
}

export const COMMUNITY_PROFILE_API = "/api/community/profile";
export const COMMUNITY_PROFILE_AVATAR_API = "/api/community/profile/avatar";

export const COMMUNITY_CHARACTERS_API = "/api/community/characters";

/** Publish a character to Discover — the USER door (the admin twin is
 *  `ADMIN_COMMUNITY_CHARACTERS_API`). A POST to the COLLECTION: the private character rides the
 *  body as `characterRef`, because the published row it creates has no path yet
 *  (§14.3). All four publishable kinds share this shape. */
export const communityCharacterPublishApi = COMMUNITY_CHARACTERS_API;

/**
 * Clone a PUBLISHED character into your own library.
 *
 * It lives under `community` rather than beside the private character routes
 * because its subject IS the published character: the segment is the catalog
 * public id, not a lineage ref. As `/api/characters/[id]/clone` it was S9.3 —
 * the one sibling in that family taking a different id tier, which is the exact
 * shape that makes a caller pass the wrong id and get a plausible 404.
 */
export function characterCloneApi(publicId: string): string {
  return `${COMMUNITY_CHARACTERS_API}/${encodeURIComponent(publicId)}/clone`;
}

/** Publish a chat as a story (POST to the collection). */
export const COMMUNITY_CHATS_API = "/api/community/chats";

/** One published story: PATCH (retitle) / DELETE (tombstone). */
export function communityChatApi(publicId: string): string {
  return `${COMMUNITY_CHATS_API}/${encodeURIComponent(publicId)}`;
}

/** Fork a published story into your own library. */
export function communityChatForkApi(publicId: string): string {
  return `${communityChatApi(publicId)}/fork`;
}

export const COMMUNITY_IMAGES_API = "/api/community/images";

export function communityImageApi(publicId: string): string {
  return `${COMMUNITY_IMAGES_API}/${encodeURIComponent(publicId)}`;
}

export const COMMUNITY_PERSONAS_API = "/api/community/personas";

/** Publish a persona — the same collection-POST shape, body `{personaRef}`. */
export const communityPersonaPublishApi = COMMUNITY_PERSONAS_API;

/** Adopt a published persona as your own. The persona is identity, so it names
 *  itself in the path (§10 A1) — it used to ride a `{publicId}` body field. */
export function communityPersonaUseApi(publicId: string): string {
  return `${COMMUNITY_PERSONAS_API}/${encodeURIComponent(publicId)}/use`;
}

/** Remix a published character into your own library. Beside `clone` because
 *  both act on the PUBLISHED character and both take the catalog public id. */
export function communityCharacterRemixApi(publicId: string): string {
  return `${COMMUNITY_CHARACTERS_API}/${encodeURIComponent(publicId)}/remix`;
}

/** A paid character's unlock for the caller: GET = the dialog's state, POST =
 *  buy it. Beside `clone` and `remix` — same catalog public id. */
export function communityCharacterUnlockApi(publicId: string): string {
  return `${COMMUNITY_CHARACTERS_API}/${encodeURIComponent(publicId)}/unlock`;
}

export const COMMUNITY_COMMENTS_API = "/api/community/comments";

export function communityCommentApi(commentId: string): string {
  return `${COMMUNITY_COMMENTS_API}/${encodeURIComponent(commentId)}`;
}

/** Polymorphic toggles/mutations — the target is `{targetKind, targetId}` in the
 *  body, resolved through `community/targets.ts` (§14.4: a per-kind route family
 *  would be 7 kinds × n verbs for nothing). */
export const COMMUNITY_FAVORITES_API = "/api/community/favorites";
export const COMMUNITY_REPORTS_API = "/api/community/reports";
export const COMMUNITY_REACTIONS_API = "/api/community/reactions";

/** Read one target's reaction state (the client's post-sign-in refresh). A READ
 *  addresses its target in the PATH (§10 A1); the POST above keeps its target in
 *  the body, because writes go through the polymorphic resolver (§14.4). */
export function reactionsForApi(targetKind: string, targetId: string): string {
  return `${COMMUNITY_REACTIONS_API}/${encodeURIComponent(targetKind)}/${encodeURIComponent(targetId)}`;
}

// ── studio ───────────────────────────────────────────────────────────────────

export const STUDIO_SESSIONS_API = "/api/studio/sessions";

/** The sessions for one character (the pill's switcher). */
export function studioSessionsForApi(characterRef: string): string {
  return `${STUDIO_SESSIONS_API}?character=${encodeURIComponent(characterRef)}`;
}

export function studioSessionApi(ref: string): string {
  return `${STUDIO_SESSIONS_API}/${encodeURIComponent(ref)}`;
}

/** Post a turn. `stream` selects the SSE representation rather than changing
 *  behaviour, which is why it stays in the query (§14.6). */
export function studioTurnsApi(ref: string, opts?: { stream?: boolean }): string {
  const base = `${studioSessionApi(ref)}/turns`;
  return opts?.stream ? `${base}?stream=1` : base;
}

/** The platform-paid LLM opener for a fresh session. */
export function studioOpenerApi(ref: string): string {
  return `${studioSessionApi(ref)}/opener`;
}

/** Generate the images for one turn. */
export function studioTurnImagesApi(turnRef: string): string {
  return `/api/studio/turns/${encodeURIComponent(turnRef)}/images`;
}

/** The opted-in community characters, searched and paged in SQL —
 *  `?q=&chip=&sort=&offset=` (`studio-community.ts`). */
export const STUDIO_COMMUNITY_API = "/api/studio/community";

/** One community list's URL (page 0; `usePagedQuery` adds the offset). The
 *  defaults (`all`, `popular`, no query) are left out, so one view is one key. */
export function studioCommunityApi(view: { q: string; chip: string; sort?: string }): string {
  const params = new URLSearchParams();
  if (view.q) params.set("q", view.q);
  if (view.chip !== "all") params.set("chip", view.chip);
  if (view.sort !== undefined && view.sort !== "popular") params.set("sort", view.sort);
  const qs = params.toString();
  return qs ? `${STUDIO_COMMUNITY_API}?${qs}` : STUDIO_COMMUNITY_API;
}

// ── images ───────────────────────────────────────────────────────────────────

/** The collection. GET lists ALL of the viewer's images (the §10.2 picker's
 *  scope); POST generates one — the `generate` verb died with §10 A5, because a
 *  POST to a collection already means "create". */
export const IMAGES_API = "/api/images";

/** My images, paged in SQL (mobile M-24): `?sort=&subject=&status=&offset=`.
 *  The first page also carries the subject list and the library summary. */
export const IMAGES_LIBRARY_API = "/api/images/library";

/** The image-model roster. Was `GET /api/images/generate` — §12 assumed it was an
 *  entitlement probe and sent it to `/api/images/entitlement`; it actually
 *  returns the catalog, so it mirrors `/api/models` instead. */
export const IMAGE_MODELS_API = "/api/images/models";

export function imageApi(id: string): string {
  return `${IMAGES_API}/${encodeURIComponent(id)}`;
}

/** The durable render task a 202 from POST /api/images points at
 *  (images/render-tasks.ts): polled until delivered / failed / expired. */
export function imageTaskApi(taskRef: string): string {
  return `${IMAGES_API}/tasks/${encodeURIComponent(taskRef)}`;
}

/** The §10.3 crossover: COPY this image's bytes into the character's avatar
 *  store. A copy, never a pointer — the avatar must survive the image's delete. */
export function imageAvatarApi(id: string): string {
  return `${imageApi(id)}/avatar`;
}

/**
 * The viewer's images, by subject. A collection scoped to exactly one parent
 * nests UNDER that parent (§10 A4), so the three competing query params
 * (`characterLineageId | personaId | scope=all`, S9) became two sub-collections
 * and a bare collection read.
 */
export type ImageScopeQuery =
  | { kind: "character"; lineageRef: string }
  | { kind: "persona"; personaRef: string }
  | { kind: "all" };

export function imagesApi(scope: ImageScopeQuery): string {
  switch (scope.kind) {
    case "character":
      return `${characterApi(scope.lineageRef)}/images`;
    case "persona":
      return `${personaApi(scope.personaRef)}/images`;
    case "all":
      return IMAGES_API;
  }
}

// ── personas / lorebooks ─────────────────────────────────────────────────────

export const PERSONAS_API = "/api/personas";

/** The active-persona selector — a named singleton, not a member of the
 *  collection (§14.11). */
export const PERSONA_ACTIVE_API = "/api/personas/active";

export function personaApi(ref: string): string {
  return `${PERSONAS_API}/${encodeURIComponent(ref)}`;
}

/** One persona's avatar bytes: GET reads, POST uploads (§10 A3 — the read used
 *  to sit on the unrelated `/api/personas/avatar/[id]`). `v` is a cache-buster
 *  stamped by the writer, part of this URL's contract (§10.9), not a filter. */
export function personaAvatarApi(ref: string, v?: number | string): string {
  const base = `${personaApi(ref)}/avatar`;
  return v === undefined ? base : `${base}?v=${encodeURIComponent(String(v))}`;
}

/** The §10.4 offer-answer: pull a published upstream into your private copy.
 *  Keyed by YOUR persona's ref, so it belongs here and not under /api/community. */
export function personaUpstreamApi(ref: string): string {
  return `${personaApi(ref)}/upstream`;
}

export const LOREBOOKS_API = "/api/lorebooks";

/** `ref` is the book's short id — §10 A2's one currency for lorebooks and their
 *  entries alike. */
export function lorebookApi(ref: string): string {
  return `${LOREBOOKS_API}/${encodeURIComponent(ref)}`;
}

export function lorebookEntriesApi(bookRef: string): string {
  return `${lorebookApi(bookRef)}/entries`;
}

export function lorebookEntryApi(bookRef: string, entryRef: string): string {
  return `${lorebookEntriesApi(bookRef)}/${encodeURIComponent(entryRef)}`;
}

// ── connection / tasks / settings / misc ─────────────────────────────────────

export const CONNECTION_KEY_API = "/api/connection/key";
export const CONNECTION_ACTIVE_API = "/api/connection/active";
export const CONNECTION_FAVORITES_API = "/api/connection/favorites";
export const CONNECTION_TEST_API = "/api/connection/test";
export const CONNECTION_OAUTH_OPENROUTER_API = "/api/connection/oauth/openrouter";

/** One provider's model list. `source` filters a collection, so it stays a query. */
export function connectionModelsApi(source: string): string {
  return `/api/connection/models?source=${encodeURIComponent(source)}`;
}

/** The managed model catalog (read-only, user-facing). The `char-` prefix was
 *  a product name in a path (§10 A3); `/api/images/models` is its twin. */
export const MODELS_API = "/api/models";

/** Which model a task is pinned to. The task is identity, so it is a PATH
 *  segment (§10 A1) — it used to be `?task=` on GET and a body field on PUT. */
export function taskBindingApi(task: string): string {
  return `/api/tasks/${encodeURIComponent(task)}/binding`;
}

/** The generate-wand's runs: POST runs a task, PATCH records the outcome. */
export const TASK_GENERATIONS_API = "/api/tasks/generations";

/** The wand's managed-vs-BYOK probe. Split off `/api/tasks/generate`'s GET,
 *  which never read runs (finding F1). */
export const TASK_ENTITLEMENT_API = "/api/tasks/entitlement";

export const SETTINGS_API = "/api/settings";
/** The signed-in user's own active sessions (VT-118: Better Auth's list is
 *  fresh-gated and 403s after a day; revoking still goes through it). */
export const ACCOUNT_SESSIONS_API = "/api/account/sessions";
/** The caller's own private-chat key record: GET reads it, PUT enrols
 *  (set-once), PATCH re-wraps on a passphrase change (CAS on `version`). Wrapped
 *  keys only — no passphrase or key ever travels here. */
export const PRIVACY_CRYPTO_API = "/api/privacy/crypto";
/** The caller's own Privacy Pass: GET the view, POST buy/renew (paid balance,
 *  2FA first), PATCH `{ autoRenew }` (lib/privacy/pass-schema.ts). */
export const PRIVACY_PASS_API = "/api/privacy/pass";
export const ONBOARDING_API = "/api/onboarding";
/** Activation-funnel events. Plural: the endpoint is the collection you POST
 *  an event into (§10 A3). */
export const ANALYTICS_EVENTS_API = "/api/analytics/events";

// ── admin ────────────────────────────────────────────────────────────────────

export const ADMIN_USERS_API = "/api/admin/users";

/** The admin account picker's search over EVERY user (email, name, ref). A
 *  static segment: refs are 12 chars, so `search` never shadows `[id]`. */
export function adminUserSearchApi(q: string): string {
  return `${ADMIN_USERS_API}/search?q=${encodeURIComponent(q)}`;
}

/** One account, by its `user.short_id` ref (§10 A2) — the same id
 *  `/admin/users/[id]` shows. */
export function adminUserApi(userRef: string): string {
  return `${ADMIN_USERS_API}/${encodeURIComponent(userRef)}`;
}

/** That account's ledger + balance. Identity is a PATH segment (§10 A1); it was
 *  a required `?userId=` query. */
export function adminUserBillingApi(userRef: string): string {
  return `${adminUserApi(userRef)}/billing`;
}

/** That account's paid-character unlocks (the admin billing page's list). */
export function adminUserUnlocksApi(userRef: string): string {
  return `${adminUserApi(userRef)}/unlocks`;
}

/** Refund & revoke one of them. */
export function adminUserUnlockRefundApi(userRef: string, unlockId: string): string {
  return `${adminUserUnlocksApi(userRef)}/${encodeURIComponent(unlockId)}/refund`;
}

/** That account's spend rollup — the admin twin of BILLING_SPEND_API, serving
 *  the same SpendSummaryResponseSchema shape. */
export function adminUserSpendApi(userRef: string): string {
  return `${adminUserApi(userRef)}/spend`;
}

/** That account's money-in history — the admin twin of BILLING_PAYMENTS_API
 *  (PaymentsResponseSchema: non-debit rows + the attempts strip). */
export function adminUserPaymentsApi(userRef: string): string {
  return `${adminUserApi(userRef)}/payments`;
}

/** One page of that account's chats for the admin viewer (`?q=`, `?offset=`),
 *  searched over every chat and message body in SQL. */
export function adminUserChatsApi(userRef: string, q = ""): string {
  const base = `${adminUserApi(userRef)}/chats`;
  return q ? `${base}?q=${encodeURIComponent(q)}` : base;
}

/** ONE of that account's chats, with its messages + model timeline. A chat ref
 *  is never `export`, so the static sibling below cannot shadow it. */
export function adminUserChatApi(userRef: string, chatRef: string): string {
  return `${adminUserApi(userRef)}/chats/${encodeURIComponent(chatRef)}`;
}

/** Export that account's chats — same graduation as the ledger above. */
export function adminChatsExportApi(userRef: string): string {
  return `${adminUserApi(userRef)}/chats/export`;
}

export const ADMIN_BILLING_RISK_API = "/api/admin/billing/risk";
export const ADMIN_BILLING_PROVIDERS_API = "/api/admin/billing/providers";
export const ADMIN_BILLING_INTEGRITY_API = "/api/admin/billing/integrity";

/** Platform totals over a window. `days` is a COUNT, not a preset range. */
export function adminBillingStatsApi(days: number): string {
  return `/api/admin/billing/stats?days=${encodeURIComponent(String(days))}`;
}

export const ADMIN_USAGE_API = "/api/admin/usage";

/** Record a moderation decision (dismiss / remove / ban) — a plural noun for
 *  the actions collection, not a bare `/moderation` verb-in-disguise (§10 A3). */
export const ADMIN_MODERATION_ACTIONS_API = "/api/admin/moderation/actions";

/**
 * The admin publish door — a COLLECTION POST with `{characterRef}` in the body,
 * mirroring the user-facing one. It was `/api/admin/publish/[id]`, one segment
 * carrying two different id types by method (S2).
 */
export const ADMIN_COMMUNITY_CHARACTERS_API = "/api/admin/community/characters";

/**
 * One live CATALOG entry, admin side: PATCH features it, DELETE unpublishes it.
 * `publicId` is the catalog id for BOTH verbs now — DELETE used to take the
 * admin's own lineage ref, which is why the old single segment meant two things
 * (finding F6).
 */
export function adminCommunityCharacterApi(publicId: string): string {
  return `${ADMIN_COMMUNITY_CHARACTERS_API}/${encodeURIComponent(publicId)}`;
}

/** Edit a published character's tags/metadata. */
export function adminCharacterMetadataApi(lineageRef: string): string {
  return `/api/admin/characters/${encodeURIComponent(lineageRef)}/metadata`;
}

/** The managed catalog, admin side. PATCH edits it — the verb left the path
 *  (`char-models/edit`), and `char-` was a product name in a URL (§10 A3/A5). */
export const ADMIN_MODELS_API = "/api/admin/models";
export const ADMIN_MODELS_HEALTH_API = "/api/admin/models/health";
export const ADMIN_MODELS_RELOAD_API = "/api/admin/models/reload";

/** One task's prompt: PATCH saves a version or activates one. The task is the
 *  path segment (§10 A1); it used to ride the body of `/prompts/edit`. */
export function adminPromptApi(task: string): string {
  return `/api/admin/prompts/${encodeURIComponent(task)}`;
}

/** That task's recent runs — a READ, so GET with the window as a query (§10 A7). */
export function adminPromptRunsApi(task: string, limit?: number): string {
  const base = `${adminPromptApi(task)}/runs`;
  return limit === undefined ? base : `${base}?limit=${encodeURIComponent(String(limit))}`;
}

/** Playground: POST one test run of a draft template+model for that task. */
export function adminPromptTestApi(task: string): string {
  return `${adminPromptApi(task)}/test`;
}

/** Playground image picker (image_screen tests): recent generated images. */
export const ADMIN_PROMPT_IMAGES_API = "/api/admin/prompts/images";

/** Flow playground: POST starts a run; GET lists recent runs. */
export const ADMIN_PROMPT_FLOWS_API = "/api/admin/prompts/flows";

/** One flow run — polled while running. */
export function adminPromptFlowRunApi(id: string): string {
  return `${ADMIN_PROMPT_FLOWS_API}/${encodeURIComponent(id)}`;
}

export const ADMIN_PROMO_CAMPAIGNS_API = "/api/admin/promo/campaigns";

export function adminPromoCampaignApi(id: string): string {
  return `${ADMIN_PROMO_CAMPAIGNS_API}/${encodeURIComponent(id)}`;
}

export function adminPromoCodesApi(id: string): string {
  return `${adminPromoCampaignApi(id)}/codes`;
}

export function adminPromoRedemptionsApi(id: string): string {
  return `${adminPromoCampaignApi(id)}/redemptions`;
}

// ── achievements ─────────────────────────────────────────────────────────────

/** The signed-in user's unlocked achievements (docs/features/celebrations.md). */
export const ACHIEVEMENTS_API = "/api/achievements";
/** POST `{ keys }` once the client has celebrated them. */
export const ACHIEVEMENTS_SEEN_API = "/api/achievements/seen";

// ── moments ──────────────────────────────────────────────────────────────────

/** Everything the attention slot may show on this navigation: unseen
 *  achievements + the server-decided asks (docs/features/celebrations.md
 *  §Server-owned moments). ONE request per pathname; replaces polling
 *  ACHIEVEMENTS_API from the shell. */
export const MOMENTS_API = "/api/moments";
/** POST `{ action: "shown" | "dismissed" | "clicked" }` for the caller's own row. */
export function momentActionApi(key: string): string {
  return `${MOMENTS_API}/${encodeURIComponent(key)}`;
}
