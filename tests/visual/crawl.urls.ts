// The crawl manifest: every page the Phase-1 crawl captures, in which auth
// states, plus the pages it deliberately does NOT (docs/testing/visual-regression.md
// §2). Derived from docs/architecture/ui-url-inventory.md §2 — one row per page
// there, plus one non-default sort/tab per page that has them — and from
// .visual/fixtures.json for every dynamic id. Paths come from the app's own URL
// builders or the manifest, never hand-spelled: a non-canonical /c/<id> 308s,
// and a crawl would capture the redirect.
//
// Session 5b's drift guard walks src/app/**/page.tsx and fails when a page is
// in neither CRAWL (by `page`) nor EXCLUDED — so a new page gets a row, here,
// in the same change.

import {
  ACHIEVEMENTS_PATH,
  BILLING_PATH,
  BILLING_PAYMENTS_PATH,
  BILLING_USAGE_PATH,
  CHARACTERS_PATH,
  CHARACTER_NEW_PATH,
  CHATS_PATH,
  CHAT_IMPORT_PATH,
  CONNECTION_PATH,
  IDEA_NEW_PATH,
  PRIVACY_PASSPHRASE_PATH,
  PRIVACY_SETTINGS_PATH,
  ADMIN_USERS_PATH,
  MY_IMAGES_PATH,
  USAGE_PATH,
  adminBillingUrl,
  characterEditorUrl,
  chatUrl,
  studioUrl,
} from "../../src/lib/app-urls.ts";
import { startUrl } from "../../src/lib/community/urls.ts";
import { withParam } from "../../src/lib/url-params.ts";
import { readManifest } from "../../scripts/lib/visual-manifest.ts";

export const STATES = ["guest", "rich", "empty", "admin"] as const;
export type State = (typeof STATES)[number];

export interface CrawlRow {
  /** Filename-safe and unique: `.visual/crawl/<state>/<name>--<viewport>.png`. */
  name: string;
  /** Canonical path + query. The capture asserts the browser ends here. */
  path: string;
  states: readonly State[];
  /** The src/app page.tsx it renders (relative to src/app) — 5b's drift guard. */
  page: string;
}

export interface ExcludedPage {
  page: string;
  reason: string;
}

const m = readManifest();

/** A manifest list entry, required: a missing one means the seed and this file
 *  disagree, which must fail loudly rather than drop a row. */
function need(list: readonly string[], i: number, what: string): string {
  const v = list[i];
  if (!v) throw new Error(`crawl.urls: manifest has no ${what}[${i}] — re-run \`npm run seed:visual\``);
  return v;
}
function needOne(v: string | null, what: string): string {
  if (!v) throw new Error(`crawl.urls: manifest has no ${what} — re-run \`npm run seed:visual\``);
  return v;
}
/** The manifest entry whose last path segment is `ref` (a fixed seed id). */
function byRef(list: readonly string[], ref: string): string {
  const v = list.find((u) => u.split("/").at(-1) === ref);
  if (!v) throw new Error(`crawl.urls: manifest has no URL ending in ${ref} — re-run \`npm run seed:visual\``);
  return v;
}

const PUBLIC = ["guest", "rich"] as const;
const GUEST = ["guest"] as const;
const SIGNED_IN = ["rich", "empty"] as const;
const RICH = ["rich"] as const;
const ADMIN = ["admin"] as const;

const character = needOne(m.publicUrls.character, "publicUrls.character");
const story = needOne(m.publicUrls.story, "publicUrls.story");
const persona = needOne(m.publicUrls.persona, "publicUrls.persona");
const tag = need(m.publicUrls.tags, 0, "publicUrls.tags");
const profile = m.accounts.rich.profileUrl;
const p = m.privateUrls;
const firstChat = need(p.chats, 0, "privateUrls.chats");
/** `/chats/<characterRef>` — the room's latest-thread URL, same character. */
const chatCharacterRef = firstChat.split("/")[2] ?? "";
const idea = need(p.ideas, 1, "privateUrls.ideas");

/** Each manifest URL as a row, named `<prefix>-<its last segment>`. */
const rowsOf = (urls: readonly string[], prefix: string, page: string, states: readonly State[]): CrawlRow[] =>
  urls.map((path) => ({ name: `${prefix}-${path.split("/").at(-1) ?? ""}`, path, states, page }));

export const CRAWL: CrawlRow[] = [
  // ── Public — guest AND rich: two different shells (§2) ────────────────────
  { name: "discover", path: "/", states: PUBLIC, page: "(public)/(discover)/page.tsx" },
  { name: "discover-sort", path: withParam("/", "sort", "new"), states: PUBLIC, page: "(public)/(discover)/page.tsx" },
  { name: "character", path: character, states: PUBLIC, page: "(public)/c/[id]/[[...slug]]/page.tsx" },
  { name: "character-comments-new", path: withParam(character, "comments", "new"), states: PUBLIC, page: "(public)/c/[id]/[[...slug]]/page.tsx" },
  { name: "gallery", path: "/i", states: PUBLIC, page: "(public)/i/page.tsx" },
  { name: "gallery-trending", path: withParam("/i", "sort", "trending"), states: PUBLIC, page: "(public)/i/page.tsx" },
  // A junk value must render the default, not 500 or redirect.
  { name: "gallery-junk-sort", path: withParam("/i", "sort", "bogus"), states: PUBLIC, page: "(public)/i/page.tsx" },
  // [0] portrait, [3] landscape (the seed orders them by source image).
  { name: "image-portrait", path: need(m.publicUrls.images, 0, "publicUrls.images"), states: PUBLIC, page: "(public)/i/[id]/page.tsx" },
  { name: "image-landscape", path: need(m.publicUrls.images, 3, "publicUrls.images"), states: PUBLIC, page: "(public)/i/[id]/page.tsx" },
  { name: "stories", path: "/s", states: PUBLIC, page: "(public)/s/page.tsx" },
  { name: "stories-week", path: withParam("/s", "time", "week"), states: PUBLIC, page: "(public)/s/page.tsx" },
  { name: "story", path: story, states: PUBLIC, page: "(public)/s/[id]/[[...slug]]/page.tsx" },
  { name: "persona", path: persona, states: PUBLIC, page: "(public)/p/[id]/[[...slug]]/page.tsx" },
  { name: "tag", path: tag, states: PUBLIC, page: "(public)/t/[tag]/page.tsx" },
  { name: "tag-images", path: withParam(tag, "tab", "images"), states: PUBLIC, page: "(public)/t/[tag]/page.tsx" },
  { name: "profile", path: profile, states: PUBLIC, page: "(public)/u/[handle]/page.tsx" },
  // The guest studio: logged-out ONLY. Signed in, /start is redirect-only and a
  // visit CLONES the character (a write), so no signed-in state is crawled.
  { name: "start-images-guest", path: startUrl(character.split("/")[2] ?? "", { to: "images" }), states: GUEST, page: "start/[id]/page.tsx" },
  { name: "profile-images", path: withParam(profile, "tab", "images"), states: PUBLIC, page: "(public)/u/[handle]/page.tsx" },
  { name: "terms", path: "/terms", states: PUBLIC, page: "terms/page.tsx" },
  { name: "privacy", path: "/privacy", states: PUBLIC, page: "(public)/privacy/page.tsx" },
  { name: "eighteen-plus", path: "/eighteen-plus", states: PUBLIC, page: "eighteen-plus/page.tsx" },

  // ── Auth / entry — guest only (a signed-in /login or /signup redirects) ───
  { name: "login", path: "/login", states: GUEST, page: "login/page.tsx" },
  { name: "signup", path: "/signup", states: GUEST, page: "signup/page.tsx" },
  { name: "forgot-password", path: "/forgot-password", states: GUEST, page: "forgot-password/page.tsx" },
  { name: "reset-password", path: "/reset-password", states: GUEST, page: "reset-password/page.tsx" },

  // ── Chats ─────────────────────────────────────────────────────────────────
  { name: "chats", path: CHATS_PATH, states: SIGNED_IN, page: "chats/(index)/page.tsx" },
  { name: "chats-drafts", path: withParam(CHATS_PATH, "view", "drafts"), states: RICH, page: "chats/(index)/page.tsx" },
  { name: "chats-archived", path: withParam(CHATS_PATH, "view", "archived"), states: RICH, page: "chats/(index)/page.tsx" },
  { name: "chats-import", path: CHAT_IMPORT_PATH, states: SIGNED_IN, page: "chats/(index)/import/page.tsx" },
  { name: "chat-latest", path: chatUrl(chatCharacterRef), states: RICH, page: "chats/[id]/page.tsx" },
  ...rowsOf(p.chats, "chat", "chats/[id]/[chatId]/page.tsx", RICH),

  // ── Studio (`/studio/<characterRef>` is redirect-only: EXCLUDED) ──────────
  { name: "studio", path: studioUrl(), states: SIGNED_IN, page: "studio/(index)/page.tsx" },
  ...rowsOf(p.studio.filter((u) => u !== studioUrl()), "studio", "studio/[characterRef]/[sessionRef]/page.tsx", RICH),

  // ── Signed-in app ─────────────────────────────────────────────────────────
  { name: "characters", path: CHARACTERS_PATH, states: SIGNED_IN, page: "(app)/characters/(index)/page.tsx" },
  { name: "characters-az", path: withParam(CHARACTERS_PATH, "sort", "az"), states: RICH, page: "(app)/characters/(index)/page.tsx" },
  { name: "characters-new", path: CHARACTER_NEW_PATH, states: SIGNED_IN, page: "(app)/characters/new/page.tsx" },
  ...rowsOf(p.characters, "character-editor", "(app)/characters/[id]/page.tsx", RICH),
  {
    name: "character-lore",
    path: characterEditorUrl(need(p.characters, 0, "privateUrls.characters").split("/").at(-1) ?? "", "lore"),
    states: RICH,
    page: "(app)/characters/[id]/lore/page.tsx",
  },
  { name: "ideas", path: need(p.ideas, 0, "privateUrls.ideas"), states: SIGNED_IN, page: "(app)/ideas/page.tsx" },
  { name: "ideas-cast", path: withParam(need(p.ideas, 0, "privateUrls.ideas"), "sort", "cast"), states: RICH, page: "(app)/ideas/page.tsx" },
  { name: "ideas-new", path: IDEA_NEW_PATH, states: SIGNED_IN, page: "(app)/ideas/new/page.tsx" },
  { name: "idea", path: idea, states: RICH, page: "(app)/ideas/[ideaRef]/page.tsx" },
  { name: "idea-spark", path: need(p.ideas, 2, "privateUrls.ideas"), states: RICH, page: "(app)/ideas/[ideaRef]/spark/page.tsx" },
  { name: "idea-cast", path: need(p.ideas, 3, "privateUrls.ideas"), states: RICH, page: "(app)/ideas/[ideaRef]/cast/(index)/page.tsx" },
  ...rowsOf(p.ideas.slice(4), "cast-member", "(app)/ideas/[ideaRef]/cast/[memberRef]/page.tsx", RICH),
  { name: "images", path: MY_IMAGES_PATH, states: SIGNED_IN, page: "images/(index)/page.tsx" },
  { name: "images-az", path: withParam(MY_IMAGES_PATH, "sort", "az"), states: RICH, page: "images/(index)/page.tsx" },
  // One of each shape (seedImage: gallery 0 portrait, 3 landscape, 6 square).
  { name: "my-image-portrait", path: byRef(p.images, "visgimgaazzz"), states: RICH, page: "images/[ref]/page.tsx" },
  { name: "my-image-landscape", path: byRef(p.images, "visgimgadzzz"), states: RICH, page: "images/[ref]/page.tsx" },
  { name: "my-image-square", path: byRef(p.images, "visgimgagzzz"), states: RICH, page: "images/[ref]/page.tsx" },
  { name: "favorites", path: "/favorites", states: SIGNED_IN, page: "(app)/favorites/page.tsx" },
  { name: "favorites-images", path: withParam("/favorites", "tab", "images"), states: RICH, page: "(app)/favorites/page.tsx" },
  // rich's /inbox runs LAST, in inbox-last.spec.ts (markAllRead); empty's has nothing to mark.
  { name: "inbox", path: "/inbox", states: ["empty"], page: "(app)/inbox/page.tsx" },
  { name: "personas", path: "/personas", states: SIGNED_IN, page: "(app)/personas/(index)/page.tsx" },
  { name: "personas-new", path: "/personas/new", states: SIGNED_IN, page: "(app)/personas/new/page.tsx" },
  ...rowsOf(p.personas, "persona-editor", "(app)/personas/[id]/page.tsx", RICH),
  { name: "lorebooks", path: "/lorebooks", states: SIGNED_IN, page: "(app)/lorebooks/(index)/page.tsx" },
  { name: "lorebooks-new", path: "/lorebooks/new", states: SIGNED_IN, page: "(app)/lorebooks/new/page.tsx" },
  ...rowsOf(p.lorebooks, "lorebook-editor", "(app)/lorebooks/[id]/page.tsx", RICH),
  { name: "achievements", path: ACHIEVEMENTS_PATH, states: SIGNED_IN, page: "(app)/achievements/page.tsx" },
  { name: "settings", path: "/settings", states: SIGNED_IN, page: "(app)/settings/page.tsx" },
  { name: "settings-account", path: "/settings/account", states: SIGNED_IN, page: "(app)/settings/account/page.tsx" },
  { name: "billing", path: BILLING_PATH, states: SIGNED_IN, page: "(app)/settings/billing/page.tsx" },
  { name: "billing-payments", path: BILLING_PAYMENTS_PATH, states: SIGNED_IN, page: "(app)/settings/billing/payments/page.tsx" },
  { name: "billing-usage", path: BILLING_USAGE_PATH, states: SIGNED_IN, page: "(app)/settings/billing/usage/page.tsx" },
  { name: "billing-usage-90d", path: withParam(BILLING_USAGE_PATH, "days", "90"), states: RICH, page: "(app)/settings/billing/usage/page.tsx" },
  // Privacy tab: the fixture accounts are not enrolled, so this is the "Set passphrase" state
  // (enrolled-locked / -unlocked are pinned in flows/private-chats-security.spec.ts).
  { name: "settings-privacy", path: PRIVACY_SETTINGS_PATH, states: SIGNED_IN, page: "(app)/settings/privacy/page.tsx" },
  { name: "settings-privacy-passphrase", path: PRIVACY_PASSPHRASE_PATH, states: SIGNED_IN, page: "(app)/settings/privacy/passphrase/page.tsx" },
  { name: "connection", path: CONNECTION_PATH, states: SIGNED_IN, page: "(app)/settings/connection/page.tsx" },
  { name: "usage", path: USAGE_PATH, states: SIGNED_IN, page: "(app)/settings/usage/page.tsx" },
  { name: "usage-7d", path: withParam(USAGE_PATH, "range", "7d"), states: RICH, page: "(app)/settings/usage/page.tsx" },

  // ── Admin (admin + 2FA) ───────────────────────────────────────────────────
  { name: "admin-users", path: ADMIN_USERS_PATH, states: ADMIN, page: "(app)/admin/users/page.tsx" },
  { name: "admin-users-name", path: withParam(ADMIN_USERS_PATH, "sort", "name"), states: ADMIN, page: "(app)/admin/users/page.tsx" },
  { name: "admin-user", path: m.adminUrls.user, states: ADMIN, page: "(app)/admin/users/[userId]/page.tsx" },
  { name: "admin-user-chats", path: m.adminUrls.userChats, states: ADMIN, page: "(app)/admin/users/[userId]/chats/page.tsx" },
  { name: "admin-user-chat", path: m.adminUrls.userChat, states: ADMIN, page: "(app)/admin/users/[userId]/chats/[chatId]/page.tsx" },
  { name: "admin-usage", path: "/admin/usage", states: ADMIN, page: "(app)/admin/usage/page.tsx" },
  { name: "admin-usage-7d", path: withParam("/admin/usage", "range", "7d"), states: ADMIN, page: "(app)/admin/usage/page.tsx" },
  { name: "admin-billing", path: adminBillingUrl(), states: ADMIN, page: "(app)/admin/billing/page.tsx" },
  { name: "admin-billing-user", path: m.adminUrls.billingUser, states: ADMIN, page: "(app)/admin/billing/page.tsx" },
  { name: "admin-analytics", path: "/admin/analytics", states: ADMIN, page: "(app)/admin/analytics/page.tsx" },
  { name: "admin-analytics-engagement", path: withParam("/admin/analytics", "tab", "engagement"), states: ADMIN, page: "(app)/admin/analytics/page.tsx" },
  { name: "admin-analytics-characters", path: "/admin/analytics/characters", states: ADMIN, page: "(app)/admin/analytics/characters/page.tsx" },
  { name: "admin-analytics-character", path: m.adminUrls.analyticsCharacter, states: ADMIN, page: "(app)/admin/analytics/characters/[character]/page.tsx" },
  { name: "admin-analytics-models", path: "/admin/analytics/models", states: ADMIN, page: "(app)/admin/analytics/models/page.tsx" },
  { name: "admin-analytics-models-cost", path: withParam("/admin/analytics/models", "sort", "cost"), states: ADMIN, page: "(app)/admin/analytics/models/page.tsx" },
  { name: "admin-analytics-model", path: m.adminUrls.analyticsModel, states: ADMIN, page: "(app)/admin/analytics/models/[model]/page.tsx" },
  { name: "admin-moderation", path: "/admin/moderation", states: ADMIN, page: "(app)/admin/moderation/page.tsx" },
  { name: "admin-moderation-resolved", path: withParam("/admin/moderation", "status", "resolved"), states: ADMIN, page: "(app)/admin/moderation/page.tsx" },
  { name: "admin-moderation-item", path: needOne(m.adminUrls.moderationItem, "adminUrls.moderationItem"), states: ADMIN, page: "(app)/admin/moderation/[kind]/[id]/page.tsx" },
  { name: "admin-moderation-audit", path: "/admin/moderation/audit", states: ADMIN, page: "(app)/admin/moderation/audit/page.tsx" },
  { name: "admin-moderation-audit-30d", path: withParam("/admin/moderation/audit", "range", "30d"), states: ADMIN, page: "(app)/admin/moderation/audit/page.tsx" },
  { name: "admin-models", path: "/admin/models", states: ADMIN, page: "(app)/admin/models/page.tsx" },
  { name: "admin-prompts", path: "/admin/prompts", states: ADMIN, page: "(app)/admin/prompts/page.tsx" },
  { name: "admin-prompt", path: m.adminUrls.promptTask, states: ADMIN, page: "(app)/admin/prompts/[task]/page.tsx" },
  { name: "admin-prompt-flows", path: "/admin/prompts/flows", states: ADMIN, page: "(app)/admin/prompts/flows/page.tsx" },
  { name: "admin-promo", path: "/admin/promo", states: ADMIN, page: "(app)/admin/promo/page.tsx" },
  { name: "admin-promo-campaign", path: m.adminUrls.promoCampaign, states: ADMIN, page: "(app)/admin/promo/[id]/page.tsx" },
];

/** rich's /inbox — captured by inbox-last.spec.ts after everything else. */
export const INBOX_LAST: CrawlRow = { name: "inbox", path: "/inbox", states: RICH, page: "(app)/inbox/page.tsx" };

/**
 * Pages the crawl does NOT capture, each for a stated reason. A redirect is
 * not a page (crawl the destination), and a page that needs a mid-flow session
 * or a soft navigation is a flow spec (prompt 8), not a crawl target.
 */
export const EXCLUDED: ExcludedPage[] = [
  { page: "(public)/c/page.tsx", reason: "redirect-only: 308 → /" },
  { page: "(public)/t/page.tsx", reason: "redirect-only: 308 → /" },
  { page: "(app)/admin/page.tsx", reason: "redirect-only: 308 → /admin/users" },
  {
    page: "studio/[characterRef]/page.tsx",
    reason: "redirect-only: 307 → the active session, and may CREATE one (activeOrNewSession) — the crawl captures the session URLs instead",
  },
  {
    page: "(public)/@modal/(.)c/[id]/[[...slug]]/page.tsx",
    reason: "intercepting overlay: renders only on a SOFT navigation from inside (public); a hard load is the /c page row — flow spec",
  },
  { page: "two-factor/page.tsx", reason: "needs a mid-flow (password-verified, factor-pending) session — flows/auth-onboarding.spec.ts" },
  { page: "onboarding/page.tsx", reason: "needs an authed-not-onboarded user — flows/auth-onboarding.spec.ts (createFlowUser onboarded:false)" },
];
