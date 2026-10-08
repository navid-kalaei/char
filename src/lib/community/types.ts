/**
 * The community layer's closed sets — ONE list per concept (fragility rule 5).
 *
 * Every one of these is a `as const` array plus its derived union, so:
 *   • the array is the single runtime source (zod enums, iteration, DB CHECKs);
 *   • the union is the single compile-time source, and a later slice adding a
 *     variant turns every exhaustive `switch` (ending in `assertNever`) into a
 *     compile error instead of a silently-wrong branch.
 *
 * Seeded here by slice 1a ahead of their consumers on purpose: the contract in
 * `docs/architecture/community.md` §4 fixes them now, and each later
 * slice extends this file rather than inventing a parallel string list beside it.
 * Nothing in slice 1a reads them yet — the target-kind subsets (reactions accept
 * character/persona/image/chat_message, comments character/chat/image, favorites
 * character/chat/image, reports all seven) are derived from `CommunityTargetKind`
 * by their own slice, never re-typed.
 *
 * This module is a pure leaf (imports nothing) so it is safe in the client bundle.
 */

/**
 * Every kind of thing the polymorphic social tables (reaction / comment /
 * favorite / content_report / notification) can point at. Target ids are the
 * PUBLIC ids — `chat_message` uses the composite `publishedChatId:seq`, and `bio`
 * uses the userId (a bio is UGC hanging off the profile, §2).
 */
export const COMMUNITY_TARGET_KINDS = [
  "character",
  "chat",
  "image",
  "persona",
  "chat_message",
  "comment",
  "bio",
] as const;
export type CommunityTargetKind = (typeof COMMUNITY_TARGET_KINDS)[number];

/**
 * What to CALL each target kind in prose — the inbox's sentences ("your story
 * was removed") and the moderation queue's type column render these. A `Record`
 * over the union, so a new kind is a compile error here rather than a row that
 * reads "chat_message". Note `chat` is a **story** in every user-facing string
 * (§3.2) — the word the public surfaces use.
 */
export const TARGET_KIND_LABELS: Record<CommunityTargetKind, string> = {
  character: "character",
  chat: "story",
  image: "image",
  persona: "persona",
  chat_message: "message",
  comment: "comment",
  bio: "bio",
};

/**
 * Why a `published_*` row was tombstoned. Rows are never physically deleted —
 * forks, remixes, continuations and lineage all have to keep their trail (§1.3).
 */
export const REMOVAL_KINDS = ["author", "moderation", "account"] as const;
export type RemovalKind = (typeof REMOVAL_KINDS)[number];

/**
 * Report reasons. `underage` and `nonconsensual` are the priority pair — they
 * carry a 24 h human-review SLA and an immediate admin email (§10.4).
 */
export const USER_REPORT_REASONS = [
  "underage",
  "nonconsensual",
  "harassment",
  "spam",
  "other",
] as const;
export type UserReportReason = (typeof USER_REPORT_REASONS)[number];

/**
 * Reserved reasons — written only by the platform, never offered in the report
 * form (`ReportSchema` validates against USER_REPORT_REASONS). `csam_hash_match`
 * is filed by the upload screen (`lib/images/csam-screen.ts`) against the sealed
 * `upload_quarantine` row; it rides the priority-email path like `underage`.
 */
export const SYSTEM_REPORT_REASONS = ["csam_hash_match"] as const;

/** Every reason a content_report row may carry (the DB CHECK + the labels). */
export const REPORT_REASONS = [...USER_REPORT_REASONS, ...SYSTEM_REPORT_REASONS] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/**
 * The single set of reason labels — the report modal's radio list, the admin
 * email's subject, and (slice 7) the queue all render THESE strings. A `Record`
 * over the union, so adding a reason is a compile error here rather than an
 * unlabelled radio somewhere (fragility rule 3: one list, never two).
 */
export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  underage: "Underage content",
  nonconsensual: "Non-consensual content",
  harassment: "Harassment or hate",
  spam: "Spam or scam",
  other: "Other",
  csam_hash_match: "CSAM hash match (upload screen)",
};

/** Inbox notification kinds (Epic E) — aggregated per (kind, target).
 *  `build_ready` is the one PRIVATE-target kind: a creator build finished while
 *  its owner wasn't watching ("«name» is ready · Chat →", wireframe §05b) — its
 *  target id is the owner's own lineage shortId, resolved in `listInbox`, never
 *  through the published-content resolver. */
export const NOTIFICATION_KINDS = [
  "reacted",
  "commented",
  "forked",
  "fork_published",
  "remixed",
  "remix_published",
  "content_removed",
  "character_updated",
  "story_published",
  "build_ready",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/**
 * The meta line under each inbox entry ("reacted · 12m" — retention wireframe
 * §3b). A `Record` over the union, so a new kind is a compile error here rather
 * than an unlabelled row (fragility rule 3: the label list is never a second
 * copy of the kind list).
 */
export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  reacted: "reacted",
  commented: "commented",
  forked: "forked chat",
  fork_published: "published fork",
  remixed: "remixed character",
  remix_published: "published remix",
  content_removed: "moderation",
  character_updated: "new version",
  story_published: "new story",
  build_ready: "ready",
};

/**
 * What an admin can do from the moderation queue (§4 `moderation_action.action`).
 * Slice 7a executes `remove` and `ban`; `dismiss` is the queue UI's (7b) — it
 * writes an action row and touches no content.
 */
export const MODERATION_ACTIONS = ["dismiss", "remove", "ban", "hold", "release_hold"] as const;
export type ModerationActionKind = (typeof MODERATION_ACTIONS)[number];

/**
 * Why an account (or one image) is under a legal hold (L1,
 * `src/lib/community/legal-hold.ts`). A hold freezes every destructive path for
 * the held user until an admin releases it or `until` passes:
 *  - `csam_report` — apparent CSAM (18 U.S.C. § 2258A one-year preservation;
 *    Canada's Mandatory Reporting Act). The upload screen places one on a match.
 *  - `takedown`, `law_enforcement`, `other` — admin-placed.
 */
export const LEGAL_HOLD_REASONS = ["csam_report", "takedown", "law_enforcement", "other"] as const;
export type LegalHoldReason = (typeof LEGAL_HOLD_REASONS)[number];

export const LEGAL_HOLD_REASON_LABELS: Record<LegalHoldReason, string> = {
  csam_report: "CSAM report (NCMEC / Canadian police)",
  takedown: "Takedown request",
  law_enforcement: "Law-enforcement request",
  other: "Other",
};

/**
 * The `moderation_action.reason` a hold's place/release row records — that
 * column is CHECK-pinned to the report reasons, so each hold reason names the
 * report category it belongs to. A `Record`, so a new hold reason is a compile
 * error here rather than a CHECK violation at runtime.
 */
export const LEGAL_HOLD_ACTION_REASON: Record<LegalHoldReason, ReportReason> = {
  csam_report: "underage",
  takedown: "nonconsensual",
  law_enforcement: "other",
  other: "other",
};

/**
 * What a `moderation_action` row can point at: any social target, plus
 * `account` — a ban's target is a USER, not a piece of content, and none of the
 * seven content kinds can honestly name one (additive delta vs. §4, recorded
 * there). Derived from the master list, never a parallel copy.
 */
export const MODERATION_TARGET_KINDS = [...COMMUNITY_TARGET_KINDS, "account"] as const;
export type ModerationTargetKind = (typeof MODERATION_TARGET_KINDS)[number];

/**
 * §5's two persona-removal depths (design brief J3: "admin picks the depth,
 * because the containment depends on what violated"):
 *  - `scrub`   — violation is the avatar/description: the persona page dies and
 *                the chip in published chats flattens to neutral "User", but the
 *                chats themselves stand;
 *  - `cascade` — violation is the name (woven through transcript text, can't be
 *                redacted): featuring published chats are removed too.
 */
export const PERSONA_REMOVAL_DEPTHS = ["scrub", "cascade"] as const;
export type PersonaRemovalDepth = (typeof PERSONA_REMOVAL_DEPTHS)[number];

/**
 * Verdict of the at-generation image screen (§10.1). `allow` ships normally,
 * `flag` ships but lands in the moderation queue (slice 7 reads these rows),
 * `refuse` is never delivered: the bytes are purged, the user is refunded, and
 * the row is kept only as the abuse trail — so a refused hash must fail the
 * provenance check (`src/lib/images/provenance.ts`).
 *
 * Stamped by the screen, never by the user. The DB CHECK is derived from this
 * list, so adding a verdict here is what forces the migration + the exhaustive
 * switches to be updated.
 */
export const IMAGE_SCREEN_VERDICTS = ["allow", "flag", "refuse"] as const;
export type ImageScreenVerdict = (typeof IMAGE_SCREEN_VERDICTS)[number];

/**
 * The reaction palette: familiar emotion emoji, closed and small. Re-pinned
 * 2026-09-27 (migration 0093) from the hi-fi placeholder glyphs, which users
 * didn't recognise. Two groups, ONE derived union:
 *
 *   • GENERAL — offered on every reaction target and the only ones that count
 *     as "loved" (Discover "Most loved", gallery Most loved, every public total
 *     via `lovedTotal`, story totals, message highlights).
 *   • NEGATIVE — offered ONLY on story messages (`NEGATIVE_REACTION_TARGET`):
 *     a reader reacts to what happens in the story, while a creator's portrait
 *     or character never collects an angry face. They never count as loved and
 *     never notify (`toggleReaction`).
 *
 * The strings are stored verbatim, so the heart keeps its U+FE0F variation
 * selector — import these constants, never retype a glyph. The DB CHECK
 * `reaction_emoji` is GENERATED from both lists plus the target rule, so
 * changing any of this means a migration (see 0093 for the shape). Labels live
 * with the ONE renderer, `REACTION_META` in components/community/reaction-bar.tsx.
 */
export const GENERAL_REACTIONS = ["❤️", "😂", "😮", "😢", "😶"] as const;
export const NEGATIVE_REACTIONS = ["😡", "🤬"] as const;
export const REACTION_EMOJI = [...GENERAL_REACTIONS, ...NEGATIVE_REACTIONS] as const;
export type ReactionEmoji = (typeof REACTION_EMOJI)[number];

// ── Per-feature target subsets (§4). DERIVED from the master list, never a
//    parallel string list: `satisfies` makes a typo or a kind the master doesn't
//    have a compile error here, and the DB CHECKs are generated from these
//    arrays, so the schema can't drift from the union either. ────────────────

/** Reactions accept character/persona/image/chat_message (not chat, comment, bio). */
export const REACTION_TARGET_KINDS = [
  "character",
  "persona",
  "image",
  "chat_message",
] as const satisfies readonly CommunityTargetKind[];
export type ReactionTargetKind = (typeof REACTION_TARGET_KINDS)[number];

/** The one target kind that also offers `NEGATIVE_REACTIONS` (see above). */
export const NEGATIVE_REACTION_TARGET = "chat_message" satisfies ReactionTargetKind;

/** The palette a target kind offers — the picker, the API refinement and the
 *  DB CHECK all agree on this rule. */
export function reactionsFor(kind: ReactionTargetKind): readonly ReactionEmoji[] {
  return kind === NEGATIVE_REACTION_TARGET ? REACTION_EMOJI : GENERAL_REACTIONS;
}

export function isNegativeReaction(emoji: ReactionEmoji): boolean {
  return (NEGATIVE_REACTIONS as readonly string[]).includes(emoji);
}

/** The public "loved" total of a per-emoji count map: general reactions only. */
export function lovedTotal(counts: Partial<Record<ReactionEmoji, number>>): number {
  return GENERAL_REACTIONS.reduce((sum, e) => sum + (counts[e] ?? 0), 0);
}

/** Reports accept ALL seven community kinds (cross-validation pass 2026-07-26)
 *  — every piece of UGC on the platform must be reportable, including a profile
 *  bio — PLUS `upload`, a platform-only kind: a content_report whose target is a
 *  sealed `upload_quarantine` row (the CSAM upload screen's match). It has no
 *  public surface, is never accepted from a user (`ReportSchema` takes
 *  COMMUNITY_TARGET_KINDS), and the moderation queue skips it until the
 *  quarantine admin slice lands — the priority email is its visibility. */
export const UPLOAD_REPORT_TARGET_KIND = "upload" as const;
export const REPORT_TARGET_KINDS = [...COMMUNITY_TARGET_KINDS, UPLOAD_REPORT_TARGET_KIND] as const;
export type ReportTargetKind = (typeof REPORT_TARGET_KINDS)[number];

/**
 * Comments accept character/chat/image (§4) — the three surfaces with a page to
 * discuss. Slice 4b mounts `chat`; slice 5 mounts the other two by passing a
 * different kind to the SAME component and table (no new plumbing).
 *
 * Deliberately NOT `chat_message` (per-message discussion belongs in a fork, not
 * a thread), `persona`/`bio` (identity surfaces, not content), or `comment`
 * (replies are `parent_id`, one level — a comment is never a comment's *target*).
 */
export const COMMENT_TARGET_KINDS = [
  "character",
  "chat",
  "image",
] as const satisfies readonly CommunityTargetKind[];
export type CommentTargetKind = (typeof COMMENT_TARGET_KINDS)[number];

/**
 * Favorites accept character/chat/image (§4) — the three things a reader saves
 * to come back to. Deliberately NOT `persona`/`bio` (identity, not content),
 * `chat_message` or `comment` (fragments of a thing you'd save whole).
 *
 * A favorite is FULLY PRIVATE (Epic G): no counts are exposed on any surface,
 * nothing is notified, and reads are `user_id`-scoped like any private table.
 * That is why this list is separate from `REACTION_TARGET_KINDS` even though
 * both are "things you can tap" — the two must never share a code path.
 */
export const FAVORITE_TARGET_KINDS = [
  "character",
  "chat",
  "image",
] as const satisfies readonly CommunityTargetKind[];
export type FavoriteTargetKind = (typeof FAVORITE_TARGET_KINDS)[number];

/** The `/favorites` tab labels — one list, rendered by the tabs and the empty
 *  state, keyed by the kind so a new favoritable kind is a compile error here. */
export const FAVORITE_TAB_LABELS: Record<FavoriteTargetKind, string> = {
  character: "Characters",
  chat: "Chats",
  image: "Images",
};

/**
 * What the §4 view counter counts. The same three kinds as favorites today, but
 * for a different reason — these are exactly the tables carrying a `view_count`
 * column (`published_character`, `published_chat`, `published_image`). Personas
 * and profiles are viewable and deliberately uncounted: views are ranking
 * currency, and neither ranks.
 */
export const VIEW_TARGET_KINDS = [
  "character",
  "chat",
  "image",
] as const satisfies readonly CommunityTargetKind[];
export type ViewTargetKind = (typeof VIEW_TARGET_KINDS)[number];

/**
 * How the character page's public-chats shelf is ordered (character wireframe
 * §01's Top | Most viewed | New chips). Lives here, in the pure leaf, because
 * the chips are rendered from this list and the query orders by it — one list.
 */
export const PUBLISHED_CHAT_SORTS = ["top", "viewed", "new"] as const;
export type PublishedChatSort = (typeof PUBLISHED_CHAT_SORTS)[number];

export const PUBLISHED_CHAT_SORT_LABELS: Record<PublishedChatSort, string> = {
  top: "Top",
  viewed: "Most viewed",
  new: "New",
};

/**
 * How the `/s` stories INDEX is ordered — a superset of the shelf's three
 * (`PUBLISHED_CHAT_SORTS`), deliberately a separate list: a character page's
 * 12-row shelf keeps the wireframe's Top | Most viewed | New chips, while a
 * global index over every story earns the fuller set. `top`, `viewed` and `new`
 * mean exactly what they mean on the shelf (same ORDER BY), so a shared
 * `/s?sort=top` link keeps its meaning; on the index `top` is LABELLED "Most
 * forked" because that is what it measures (forks, then length — stories have
 * no reactions of their own, see `chatShelfOrder`).
 *
 * `trending` is the default: recent engagement, decayed by age, so the top of
 * the page changes and a brand-new story can surface without already having
 * months of views. `messages` is the length ranking — a long story is a
 * reasonable thing to go looking for.
 */
export const STORY_INDEX_SORTS = ["trending", "new", "viewed", "top", "messages"] as const;
export type StoryIndexSort = (typeof STORY_INDEX_SORTS)[number];
export const DEFAULT_STORY_INDEX_SORT: StoryIndexSort = "trending";

export const STORY_INDEX_SORT_LABELS: Record<StoryIndexSort, string> = {
  trending: "Trending",
  new: "Newest",
  viewed: "Most viewed",
  top: "Most forked",
  messages: "Most messages",
};

/** How a comment list is ordered (wireframe §05's Top | New tabs). */
export const COMMENT_SORTS = ["top", "new"] as const;
export type CommentSort = (typeof COMMENT_SORTS)[number];

/**
 * The two reasons that carry the §10.4 24 h SLA: human review within a day, and
 * an IMMEDIATE admin email at report creation (slice 3b — until the queue UI
 * lands in slice 7, that email is the only thing that makes a report visible).
 * Everything else is 72 h, oldest-waiting.
 */
export const PRIORITY_REPORT_REASONS = [
  "underage",
  "nonconsensual",
  "csam_hash_match",
] as const satisfies readonly ReportReason[];
export type PriorityReportReason = (typeof PRIORITY_REPORT_REASONS)[number];

export function isPriorityReason(reason: ReportReason): reason is PriorityReportReason {
  return (PRIORITY_REPORT_REASONS as readonly ReportReason[]).includes(reason);
}

// ── The composite `chat_message` target id (§4: `publishedChatId:seq`). ONE
//    builder + ONE parser, here in the pure leaf so pages (server), the social
//    tables' resolver, and client components all spell it identically. ────────

export function chatMessageTargetId(publishedChatId: string, seq: number): string {
  return `${publishedChatId}:${seq}`;
}

export function parseChatMessageTargetId(
  id: string,
): { publishedChatId: string; seq: number } | null {
  const m = /^([^:]+):(\d{1,9})$/.exec(id);
  if (!m?.[1] || !m[2]) return null;
  const seq = Number(m[2]);
  return seq >= 1 ? { publishedChatId: m[1], seq } : null;
}

// ── Tags (slice 6c) ─────────────────────────────────────────────────────────

/**
 * A tag's IDENTITY: lowercase, alphanumerics only. "Sci-Fi", "sci fi" and
 * "SciFi" are one tag, so they must be one `/t/[tag]` URL, one count and one
 * page — and the character-store's own NSFW check has always used exactly this
 * form. It lives here, in the pure client-safe leaf, because both halves need
 * it: `characters.ts` normalizes what it STORES, `urls.ts` normalizes what it
 * LINKS to, and a client chip does the same on the way out. Three copies of a
 * normalizer is three ways to disagree about whether two tags are the same tag.
 *
 * Display spelling is never normalized — a page shows the spelling the creator
 * typed and links by the key.
 */
export function tagKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * How the global gallery is ordered (retention wireframe §1a, extended by the
 * owner 2026-08-20 from the original two-chip set). One list; the chips render
 * from it (in this order, default first) and the query orders by it. Tag
 * scoping is still `/t/[tag]`'s job, not a filter row competing with the art.
 *
 * `"top"` is the WIRE VALUE for "Most loved" — kept so shared `?sort=top` URLs
 * and the three hardcoded callers (`/t/[tag]`, Discover, the OG card) keep
 * meaning the all-time ranking without churn.
 */
export const GALLERY_SORTS = ["trending", "new", "top", "viewed", "chatted", "commented"] as const;
export type GallerySort = (typeof GALLERY_SORTS)[number];

export const GALLERY_SORT_LABELS: Record<GallerySort, string> = {
  trending: "Trending",
  new: "New",
  top: "Most loved",
  viewed: "Most viewed",
  chatted: "Most chatted",
  commented: "Most commented",
};

/**
 * WHERE an image is being browsed FROM — the vocabulary behind `/i/<id>`'s
 * `?from=`.
 *
 * An image page is never a leaf: it has ‹ ›, a filmstrip and a ✕, and all three
 * are questions about the SHELF the reader was looking at, not about the image.
 * The image row alone cannot answer them — one image sits in the global
 * gallery, a tag, its character's gallery, its publisher's profile and its
 * owner's library at once — so the shelf rides the URL. Absent means the
 * character's own gallery, which is where a bare/shared link belongs.
 *
 * Grammar (`kind[:key][:sort]`, serialized by `imageOriginParam` in urls.ts,
 * parsed by `parseImageOrigin` in validators.ts): every field is `[a-z0-9_]`,
 * so `:` splits unambiguously — a handle, a tagKey and every sort literal
 * exclude it by construction.
 */
export const IMAGE_ORIGIN_KINDS = ["character", "gallery", "tag", "user", "mine"] as const;
export type ImageOriginKind = (typeof IMAGE_ORIGIN_KINDS)[number];

/** The profile images tab's Top | New switch. It is CLIENT state there (a
 *  reorder of already-rendered rows earns no URL), but it must reach the image
 *  page anyway: prev/next that disagree with the grid the reader just tapped is
 *  the whole bug this param exists to fix. */
export const PROFILE_IMAGE_SORTS = ["top", "new"] as const;
export type ProfileImageSort = (typeof PROFILE_IMAGE_SORTS)[number];
/** The order a profile opens in — also the `?sort=` value omitted from the URL,
 *  so a bare `/u/<handle>` stays the canonical link. `parseProfileImageSort`
 *  falls back to it, and the image `origin` param assumes it. */
export const DEFAULT_PROFILE_IMAGE_SORT: ProfileImageSort = "top";

export type ImageOrigin =
  | { kind: "character" }
  | { kind: "gallery"; sort: GallerySort }
  | { kind: "tag"; tag: string }
  | { kind: "user"; handle: string; sort: ProfileImageSort }
  | { kind: "mine" };

/** The default — a bare `/i/<id>`, and the fallback for anything unparseable or
 *  unreadable. Never null: the page always has a shelf to fall back to. */
export const CHARACTER_ORIGIN: ImageOrigin = { kind: "character" };

/**
 * The tag page's All | Characters | Images segment (wireframe §4a). `all` is a
 * MIXED grid, not two stacked lists — the wireframe's point is that a tag reads
 * as a place.
 */
export const TAG_SEGMENTS = ["all", "characters", "images"] as const;
export type TagSegment = (typeof TAG_SEGMENTS)[number];

export const TAG_SEGMENT_LABELS: Record<TagSegment, string> = {
  all: "All",
  characters: "Characters",
  images: "Images",
};

/**
 * How a user answers the "the creator published a newer version" offer on a
 * persona copy (§10.4 offer-never-push, persona wireframe §04):
 *
 *  - `update`    one-tap; UNEDITED copies only (the server refuses an edited one)
 *  - `overwrite` the edited-copy choice: take theirs, my edits go — explicit
 *  - `separate`  keep mine untouched, add a second persona at the new version
 *  - `dismiss`   "Keep mine" — the badge clears until the NEXT version
 *
 * Lives here (not beside its server implementation) because the choice sheet is
 * a client component: one declaration, imported by both halves (rule 11).
 */
export const UPSTREAM_MODES = ["update", "overwrite", "separate", "dismiss"] as const;
export type UpstreamMode = (typeof UPSTREAM_MODES)[number];
