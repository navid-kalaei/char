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

// RELATIVE on purpose (the one exception to "intra-lib imports use @/lib/…"):
// the visual-regression tooling loads this file through Playwright's plain
// require (tests/visual/crawl.urls.ts and every flow spec), which resolves no
// `@/` alias — the alias form broke every visual run. `url-params.ts` has no
// imports of its own, so the chain ends there.
import { withParam } from "./url-params";

/** The conversations index — the parent every chat room deletes back to (§11.2). */
export const CHATS_PATH = "/chats";

/** The chat room: /chats/[characterRef] (active chat) or /chats/[..]/[chatRef].
 *  Plural since the URL redesign: one namespace for the index, the import tool
 *  and the rooms, instead of the old `/chat` vs `/chats` split (§13). */
export function chatUrl(characterRef: string, chatRef?: string): string {
  const base = `${CHATS_PATH}/${encodeURIComponent(characterRef)}`;
  return chatRef ? `${base}/${encodeURIComponent(chatRef)}` : base;
}

/** Chat import (ST file/URL) — a tool that imports CHATS, so it lives with them
 *  rather than owning a bare root word (§13: `/import` → `/chats/import`). */
export const CHAT_IMPORT_PATH = "/chats/import";

/**
 * True on a chat ROOM, false on the `/chats` index and on `/chats/import`.
 *
 * The chat room suppresses page chrome (the footer, the Discord invite modal):
 * it owns the whole viewport and its own header. That used to be
 * `pathname.startsWith("/chat")`, which was exact while `/chat` was a namespace
 * of its own — after the `/chat` → `/chats` merge (§13) the same test would
 * silently strip the chrome off the index and the import tool too, so the
 * predicate lives here once and both call sites import it.
 */
export function isChatRoom(pathname: string | null | undefined): boolean {
  if (!pathname || !pathname.startsWith(`${CHATS_PATH}/`)) return false;
  return pathname !== CHAT_IMPORT_PATH && !pathname.startsWith(`${CHAT_IMPORT_PATH}/`);
}

/** The chat-driven image Studio: /studio/[characterRef] (resumes the active
 *  session) or /studio/[..]/[sessionRef]. */
export function studioUrl(characterRef?: string, sessionRef?: string): string {
  if (!characterRef) return "/studio";
  const base = `/studio/${encodeURIComponent(characterRef)}`;
  return sessionRef ? `${base}/${encodeURIComponent(sessionRef)}` : base;
}

/** A studio SESSION — `/studio/<ref>…` — as opposed to the `/studio` index (a
 *  tab-bar destination). The session owns its viewport and composer, so the
 *  attention slot holds there (`lib/moments/routes.ts`). */
export function isStudioSession(pathname: string | null | undefined): boolean {
  return !!pathname && pathname.startsWith(`${studioUrl()}/`);
}

/** `?image=<ref>` on a studio session URL: open the room with that image on the
 *  canvas (the image viewer's "Open in Studio", M-29). Read once and stripped. */
export const STUDIO_IMAGE_PARAM = "image";

/** Your characters — the private collection index (was `/library`; §13: an index
 *  must share its members' namespace, and `/characters/<id>` are its children). */
export const CHARACTERS_PATH = "/characters";

/** "My images" — the viewer's own cross-character image library, the private
 *  twin of the public `/i` gallery. It lived in `nav-images.tsx` until the
 *  image page needed it as a ✕ target: that file is `"use client"`, and a
 *  server module importing a value from one is the export trap. A private page
 *  path belongs here anyway (this file's whole job). */
export const MY_IMAGES_PATH = "/images";

/** One of your own images — the private viewer, `/images/<ref>`. `ref` is
 *  `generated_image.short_id`, which is already the client-visible
 *  `GeneratedImageView.id`. Owner-scoped: anyone else's ref 404s. */
export function myImageUrl(ref: string): string {
  return `${MY_IMAGES_PATH}/${encodeURIComponent(ref)}`;
}

/** `/images/<ref>` (the viewer, in flow inside the rail shell) as opposed to the
 *  `/images` index — the footer skips it exactly as it skips `/i/<id>`. */
export function isMyImagePage(pathname: string | null | undefined): boolean {
  return !!pathname && pathname.startsWith(`${MY_IMAGES_PATH}/`);
}

/** The blank-card creator — the flow that directly creates a character, so it
 *  takes the collection's `new` (§13). The AI pipeline starts at `/ideas/new`. */
export const CHARACTER_NEW_PATH = "/characters/new";

// "images" was retired with the form-based image page (2026-08-17) — image
// generation lives in the Studio (studioUrl); the old route is gone and 404s.
// `lore` is the only real sub-resource left: since the URL redesign the BARE
// member URL is the editor (§11.5 — no verbs in paths), so `edit` is not a
// segment any more.
export type CharacterSubpage = "lore";

/** A character's private pages. With no `sub` this is the EDITOR: the bare
 *  member URL is the editing surface on private surfaces (§11.5), the same shape
 *  `/personas/<id>` and `/lorebooks/<id>` already had. */
export function characterEditorUrl(ref: string, sub?: CharacterSubpage): string {
  const base = `${CHARACTERS_PATH}/${encodeURIComponent(ref)}`;
  return sub ? `${base}/${sub}` : base;
}

// `characterAvatarUrl` used to live here as the file's one documented exception
// to the short-id rule — it is an `/api/…` byte path, not a page path. It moved
// to `lib/api-urls.ts`, which is now the home for all of those; import it from
// there.

// ── The character creator (idea → nominees → cast → member sheet) ────────────
// The URL tree mirrors the domain tree: an idea owns its cast, a cast member
// owns its sheet. `ideaRef` = creator_idea.short_id, `memberRef` =
// creator_cast_member.short_id. The character's own ref only appears once the
// member is READY (born) — via chatUrl/characterEditorUrl, never here.

/** The ideas index — the "Your ideas" shelf. A root namespace since the URL
 *  redesign: an idea is not a character, and `ideas` was a pseudo-id polluting
 *  the `/characters` collection (§13). */
export function creatorIdeasUrl(): string {
  return "/ideas";
}

/** Spark — the one-sentence idea that starts the AI pipeline (was
 *  `/characters/new`, which created an IDEA rather than a character). */
export const IDEA_NEW_PATH = "/ideas/new";

/** One idea: its nominees, deal / pick / build. */
export function creatorIdeaUrl(ideaRef: string): string {
  return `${creatorIdeasUrl()}/${encodeURIComponent(ideaRef)}`;
}

/** Re-open an existing idea's sentence for editing (was `/characters/new?from=`,
 *  which put identity in a query — §11.1). */
export function creatorIdeaSparkUrl(ideaRef: string): string {
  return `${creatorIdeaUrl(ideaRef)}/spark`;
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

/** The public privacy page (private chats, what is and isn't kept). Public and
 *  proxy-allowlisted; `PRIVACY_MEMORY_PATH` is its "no long-term memory" section,
 *  the target of every "Why?" link in a private chat. */
export const PRIVACY_PATH = "/privacy";
export const PRIVACY_MEMORY_PATH = `${PRIVACY_PATH}#memory`;

/** Settings → Privacy: private-chat security (change passphrase, lock timer). */
export const PRIVACY_SETTINGS_PATH = "/settings/privacy";
/** The full-page passphrase setup (a page, not a modal: it must survive a phone
 *  keyboard and a stray tap). */
export const PRIVACY_PASSPHRASE_PATH = `${PRIVACY_SETTINGS_PATH}/passphrase`;
/** Where the change-passphrase form lives, for the "set a new passphrase" prompt. */
export const PRIVACY_CHANGE_PASSPHRASE_PATH = `${PRIVACY_SETTINGS_PATH}#change-passphrase`;
/** The setup page, carrying where to go afterwards. `next` is re-sanitised by
 *  the page (`safeNextPath`); a bare "/" carries nothing worth keeping. */
export function privateSetupUrl(next?: string): string {
  return next && next !== "/" ? withParam(PRIVACY_PASSPHRASE_PATH, "next", next) : PRIVACY_PASSPHRASE_PATH;
}

/** Provider connection / BYOK — it is provider SETTINGS, so it lives under
 *  `/settings` instead of owning a bare root word (§13). This is also the
 *  OpenRouter PKCE `callback_url`: changing it means changing the OpenRouter
 *  dashboard too (docs/operations/deployment.md). */
export const CONNECTION_PATH = "/settings/connection";
/** The wallet — balance, top-ups, ledger. Account SETTINGS by the same §13
 *  reasoning, so it lives under `/settings`. Linked from the sidebar's Wallet
 *  row and the settings tab strip. */
export const BILLING_PATH = "/settings/billing";
/** Account settings — email/password, 2FA, and the delete-account dialog. The
 *  base of `ENROLL_2FA_PATH` (`lib/auth/auth-paths.ts`), spelled once here. */
export const ACCOUNT_SETTINGS_PATH = "/settings/account";
/** 2FA enrolment, coming back to `next` afterwards (re-sanitised by the account
 *  page's own `safeNextPath`; a bare "/" carries nothing worth keeping). */
export function twoFactorEnrolUrl(next?: string): string {
  const base = withParam(ACCOUNT_SETTINGS_PATH, "enroll", "2fa");
  return next && next !== "/" ? withParam(base, "next", next) : base;
}
/** The achievements page — every key in the closed union, locked or unlocked
 *  (docs/features/celebrations.md §Achievements). Linked from the sidebar's
 *  account cluster beside Settings. */
export const ACHIEVEMENTS_PATH = "/achievements";
/** The two billing record pages under the overview: money-in (top-ups,
 *  refunds, promo credits + receipts) and money-out (day×category spend). */
export const BILLING_PAYMENTS_PATH = "/settings/billing/payments";
export const BILLING_USAGE_PATH = "/settings/billing/usage";
/** The token/activity log (usage_event) — a separate surface from the money
 *  pages above: tokens/latency/BYOK activity, never wallet charges. */
export const USAGE_PATH = "/settings/usage";

// ── Admin ───────────────────────────────────────────────────────────────────
// The admin surfaces are private twice over (the (app) gates + requireAdmin),
// but their paths are still spelled once here — the alerts and the audit links
// that point INTO them are emitted from lib code, not from the pages.

/** The user table (§13: it was rendered at `/admin`, whose members already
 *  lived at `/admin/users/<id>` with no parent index). */
export const ADMIN_USERS_PATH = "/admin/users";

/** One account's detail page. `userRef` is `user.short_id` — §10 A2's one id
 *  currency, shared with `/api/admin/users/[id]/…`, so the page URL an admin
 *  copies works against the API and back. */
export function adminUserUrl(userRef: string): string {
  return `${ADMIN_USERS_PATH}/${encodeURIComponent(userRef)}`;
}

/** That account's chat viewer, optionally with ONE conversation open — the
 *  selected chat is a path segment now, not `?chat=` (§11.1: a param that
 *  selects a resource is identity). */
export function adminUserChatsUrl(userRef: string, chatRef?: string): string {
  const base = `${adminUserUrl(userRef)}/chats`;
  return chatRef ? `${base}/${encodeURIComponent(chatRef)}` : base;
}

/** Billing ops, optionally scoped to one account — the payment-anomaly Discord
 *  alerts' deep-link target (§11.10: server-read, so it survives SSR). */
export function adminBillingUrl(userRef?: string): string {
  return userRef ? `/admin/billing?user=${encodeURIComponent(userRef)}` : "/admin/billing";
}

/** One promo campaign's detail page — the budget-exhausted Discord alert's
 *  deep-link target (promo/budget-alert.ts). */
export function adminPromoCampaignUrl(campaignId: string): string {
  return `/admin/promo/${encodeURIComponent(campaignId)}`;
}

/** One reported target's moderation detail. `kind` is a `COMMUNITY_TARGET_KIND`
 *  verbatim, underscore and all (§15.11: a hyphenated URL alias would be a
 *  second parallel list of the union). A `chat_message` id is the composite
 *  `<storyId>:<seq>`, which encodeURIComponent handles. */
export function adminModerationItemUrl(kind: string, targetId: string): string {
  return `/admin/moderation/${encodeURIComponent(kind)}/${encodeURIComponent(targetId)}`;
}
