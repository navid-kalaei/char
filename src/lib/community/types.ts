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
 * `docs/roadmap/community/architecture.md` §4 fixes them now, and each later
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
 * Why a `published_*` row was tombstoned. Rows are never physically deleted —
 * forks, remixes, continuations and lineage all have to keep their trail (§1.3).
 */
export const REMOVAL_KINDS = ["author", "moderation", "account"] as const;
export type RemovalKind = (typeof REMOVAL_KINDS)[number];

/**
 * Report reasons. `underage` and `nonconsensual` are the priority pair — they
 * carry a 24 h human-review SLA and an immediate admin email (§10.4).
 */
export const REPORT_REASONS = [
  "underage",
  "nonconsensual",
  "harassment",
  "spam",
  "other",
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** Inbox notification kinds (Epic E) — aggregated per (kind, target). */
export const NOTIFICATION_KINDS = [
  "reacted",
  "commented",
  "forked",
  "fork_published",
  "remixed",
  "remix_published",
  "content_removed",
  "character_updated",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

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

/** The reaction palette — pinned 2026-07-25, deliberately small and closed. */
export const REACTION_EMOJI = ["❤️", "🔥", "😂", "😭", "😳", "👀"] as const;
export type ReactionEmoji = (typeof REACTION_EMOJI)[number];
