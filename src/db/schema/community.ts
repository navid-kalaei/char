import {
  pgTable,
  primaryKey,
  uniqueIndex,
  index,
  check,
  foreignKey,
  text,
  integer,
  bigint,
  boolean,
  jsonb,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { bytea } from "./avatar";
import { REMOVAL_KIND_LIST, STORED_VERDICT_LIST, sqlList } from "./check-lists";
import {
  COMMENT_TARGET_KINDS,
  COMMUNITY_TARGET_KINDS,
  FAVORITE_TARGET_KINDS,
  MODERATION_ACTIONS,
  MODERATION_TARGET_KINDS,
  NOTIFICATION_KINDS,
  GENERAL_REACTIONS,
  NEGATIVE_REACTION_TARGET,
  NEGATIVE_REACTIONS,
  REACTION_TARGET_KINDS,
  REPORT_REASONS,
  REPORT_TARGET_KINDS,
  VIEW_TARGET_KINDS,
  LEGAL_HOLD_REASONS,
} from "../../lib/community/types";
import { STORED_ROLES } from "../../lib/inference/message-roles";

// Community slice 3a — persona publishing (architecture.md §3.4).
//
// Publishing is a SNAPSHOT-COPY across the isolation boundary (§1): the private
// `persona` row stays mutable and userId-scoped; each publish freezes an
// immutable version row here. Personas have no content-addressed store, so the
// version copies its bytes (name/description/avatar) — unlike characters, which
// pin a `card_id`. Rows in these tables are NEVER physically deleted: deletion
// is a tombstone (`removed_at`/`removed_kind`) so pinned snapshots in published
// chats (slice 4) and attribution chains keep rendering.

// `sqlList` / `REMOVAL_KIND_LIST` / `STORED_VERDICT_LIST` live in ./check-lists
// — slice 5a gave `character.ts` the same two CHECKs, and two hand-written
// copies of a union's SQL spelling always drift (fragility rule 3).
const KINDS = REMOVAL_KIND_LIST;
const STORED_VERDICTS = STORED_VERDICT_LIST;

export const publishedPersona = pgTable(
  "published_persona",
  {
    // §7.1 humane public id (~12 chars, unambiguous alphabet) — see
    // src/lib/short-id.ts. The PK arbitrates collisions.
    publicId: text("public_id").primaryKey().notNull(),
    // No FK: the row must survive publisher account deletion (attribution
    // flattens to "deleted user" at read time — §3.4).
    sourceUserId: text("source_user_id"),
    // No FK: survives deletion of the private persona (that's the tombstone path).
    sourcePersonaId: text("source_persona_id").notNull(),
    currentSeq: integer("current_seq").notNull(),
    publishedAt: bigint("published_at", { mode: "number" }).notNull(),
    removedAt: bigint("removed_at", { mode: "number" }),
    removedKind: text("removed_kind"),
  },
  (table) => [
    // Republish appends a version to the SAME public identity, never a second
    // row (§3.4) — this index is what makes the publish upsert race-safe. Its
    // leading column also serves the profile-page "published personas by user"
    // listing, so no separate source_user_id index is needed.
    uniqueIndex("published_persona_source_idx").on(table.sourceUserId, table.sourcePersonaId),
    check("published_persona_removed_kind", sql.raw(`removed_kind IS NULL OR removed_kind IN (${KINDS})`)),
    // Tombstone fields travel together — a kind without a timestamp (or vice
    // versa) is a write-path bug, not a representable state.
    check("published_persona_removed_pair", sql`(removed_at IS NULL) = (removed_kind IS NULL)`),
  ],
);

export const publishedPersonaVersion = pgTable(
  "published_persona_version",
  {
    publicId: text("public_id").notNull(),
    seq: integer().notNull(),
    name: text().notNull(),
    description: text().notNull(),
    // Byte COPY of the persona avatar at publish time (post §10.2 provenance
    // gate), so the snapshot can never break when the source image is deleted.
    // NULL = published avatar-less (renders as the neutral chip).
    avatarBlob: bytea("avatar_blob"),
    screenVerdict: text("screen_verdict").notNull(),
    publishedAt: bigint("published_at", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.publicId, table.seq] }),
    foreignKey({
      columns: [table.publicId],
      foreignColumns: [publishedPersona.publicId],
      name: "published_persona_version_public_id_fkey",
    }),
    check("published_persona_version_verdict", sql.raw(`screen_verdict IN (${STORED_VERDICTS})`)),
  ],
);

// ── Community slice 4a — chat publishing (architecture §3.2).
//
// A publish freezes the VISIBLE transcript (hidden messages and non-selected
// swipes excluded) into an immutable copy; the live chat stays private and
// editable. Unlike personas there are no versions: one chat publishes exactly
// once (the source unique index), the transcript never changes, and only
// title/description stay editable (decision 20). Deletion tombstones (§1.3).

export const publishedChat = pgTable(
  "published_chat",
  {
    publicId: text("public_id").primaryKey().notNull(),
    // No FK: the publication must survive deletion of the private chat (that's
    // the tombstone path). Also the owner-side "Published ✓" badge join.
    sourceChatId: text("source_chat_id").notNull(),
    // No FK: survives publisher account deletion (attribution flattens to
    // "deleted user" at read time). NEVER read for attribution when
    // `anonymous` — anonymous rows keep the link for moderation only (§11 /
    // ToS §5: anonymous to the public, not to Char).
    publisherUserId: text("publisher_user_id"),
    anonymous: boolean().notNull().default(false),
    // Presentation — editable post-publish (decision 20), unlike the transcript.
    title: text().notNull(),
    description: text().notNull().default(""),
    // The B1 gate's receipts: the live catalog entry at publish time + the exact
    // card snapshot the chat composed against (4b forks pin this, decision 4).
    characterPublicId: text("character_public_id").notNull(),
    characterCardId: text("character_card_id").notNull(),
    // Frozen display name (additive vs. architecture §3.2, noted there): the
    // header must keep rendering after the catalog entry is renamed/removed,
    // without parsing card JSONB per page view.
    characterName: text("character_name").notNull(),
    // Frozen speaker label for the user's turns — what `{{user}}` rendered to
    // and what the "as …" chip says. Same posture as character_name: a story
    // must render without any live persona/account lookup. Since 2026-09-18 a
    // persona is OPTIONAL for publishing, so this is the ONE name the page
    // reads (persona name / account first name / "You" when anonymous — the
    // rule lives in published-chats.ts, `speakerNameFor`).
    speakerName: text("speaker_name").notNull(),
    // Pinned persona version (§3.4), NULL when the publisher had no LIVE-
    // published active persona at publish time. When set, the version row
    // survives persona tombstoning, so the chip's avatar snapshot always
    // renders — linked when attributed, unlinked when anonymous (a live link
    // would out the publisher). Both columns travel together (CHECK below).
    personaPublicId: text("persona_public_id"),
    personaVersionSeq: integer("persona_version_seq"),
    // Continuation provenance — dormant until 4b's fork flow stamps them.
    forkOfPublishedChatId: text("fork_of_published_chat_id"),
    forkPointSeq: integer("fork_point_seq"),
    // Frozen at publish (the transcript can't change) — additive vs. §3.2 so
    // list rows never COUNT the message table.
    messageCount: integer("message_count").notNull(),
    // §10.1 allow|flag, merged across the chunked transcript screen (any flag →
    // flag) — the slice-7 queue's trail, same posture as
    // published_persona_version.screen_verdict. Refuse never creates a row.
    // A post-publish title/description edit re-screens and can only WORSEN this
    // (allow → flag), never clear a transcript flag.
    screenVerdict: text("screen_verdict").notNull(),
    // Denormalized counters: counting logic ships in slice 6 (views) / 4b (forks).
    viewCount: integer("view_count").notNull().default(0),
    forkCount: integer("fork_count").notNull().default(0),
    publishedAt: bigint("published_at", { mode: "number" }).notNull(),
    removedAt: bigint("removed_at", { mode: "number" }),
    removedKind: text("removed_kind"),
  },
  (table) => [
    // One publication per source chat, forever — a tombstoned publication 409s
    // on republish (permanence is what the user agreed to). Leading column also
    // serves the profile/owner listings, like published_persona_source_idx.
    uniqueIndex("published_chat_source_idx").on(table.publisherUserId, table.sourceChatId),
    // The persona page's "published chats using this persona" shelf.
    index("published_chat_persona_idx")
      .on(table.personaPublicId)
      .where(sql`removed_at IS NULL`),
    // The character page's public-chats shelf (slice 5a) — the same shape, and
    // it will be the hot one: `/c/[id]` is the anchor surface every link points
    // at. Partial on the predicate the read always carries (EXPLAIN'd at 200k
    // rows: seq scan 21 ms → index scan 0.06 ms).
    index("published_chat_character_idx")
      .on(table.characterPublicId)
      .where(sql`removed_at IS NULL`),
    // The Continuations shelf (slice 4b): "which published stories forked from
    // THIS one". Partial on both predicates the read always carries, so the
    // index only holds the handful of rows that are actually forks — the vast
    // majority of published_chat rows are not (EXPLAIN'd at 200k rows: seq scan
    // 18 ms → index scan 0.04 ms).
    index("published_chat_fork_idx")
      .on(table.forkOfPublishedChatId)
      .where(sql`fork_of_published_chat_id IS NOT NULL AND removed_at IS NULL`),
    // The /s stories index (stories discovery). Two partial indexes over the
    // live set, the gallery's `published_image_live_recent_idx` posture:
    // recency serves the "new" chip AND the shell's storiesNavVisible probe
    // (which runs on nearly every navigation); the fork/length/recency triple
    // serves the "top" (Most forked) sort — the /s default is now Trending, a computed
    // score no index can order by (see `storyIndexOrder`). EXPLAIN'd at 200k rows: top-N heapsort
    // 34 ms seq scan → ordered index scan. "viewed" deliberately has no index —
    // a secondary chip riding a 240-cap top-N is fine until view counts carry
    // real weight.
    // <!-- ponytail: no view_count index; add (view_count DESC, published_at
    //      DESC) WHERE removed_at IS NULL if /s?sort=viewed ever shows up in
    //      slow-query logs -->
    index("published_chat_live_recent_idx")
      .on(table.publishedAt.desc())
      .where(sql`removed_at IS NULL`),
    index("published_chat_live_top_idx")
      .on(table.forkCount.desc(), table.messageCount.desc(), table.publishedAt.desc())
      .where(sql`removed_at IS NULL`),
    check("published_chat_removed_kind", sql.raw(`removed_kind IS NULL OR removed_kind IN (${KINDS})`)),
    check("published_chat_removed_pair", sql`(removed_at IS NULL) = (removed_kind IS NULL)`),
    check("published_chat_verdict", sql.raw(`screen_verdict IN (${STORED_VERDICTS})`)),
    // A persona pin is (public id, version seq) or nothing — half a pin is a
    // write-path bug, not a representable state.
    check(
      "published_chat_persona_pair",
      sql`(persona_public_id IS NULL) = (persona_version_seq IS NULL)`,
    ),
  ],
);

export const publishedChatMessage = pgTable(
  "published_chat_message",
  {
    publishedChatId: text("published_chat_id").notNull(),
    /** 1-based position in the FROZEN transcript (renumbered dense over the
     *  visible messages — source seqs have hidden-message gaps). Also the
     *  public half of the `chat_message` reaction/report target id,
     *  `publishedChatId:seq`. */
    seq: integer().notNull(),
    role: text().notNull(),
    /** Rendered content ({{char}}/{{user}} macros resolved at freeze time —
     *  readers have no live template context, and the raw macros would leak
     *  nothing but look broken). */
    content: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.publishedChatId, table.seq] }),
    foreignKey({
      columns: [table.publishedChatId],
      foreignColumns: [publishedChat.publicId],
      name: "published_chat_message_chat_id_fkey",
    }).onDelete("cascade"),
    check("published_chat_message_role", sql.raw(`role IN (${sqlList(STORED_ROLES)})`)),
  ],
);

// ── Community slice 3b — the first two SHARED social tables (architecture §4).
//
// Both are polymorphic over `CommunityTargetKind`: one table serves every
// content type, so slice 4/5 mount their kinds by adding a subject resolver, not
// another table. The CHECKs below are GENERATED from the unions in
// lib/community/types.ts — adding a kind/emoji/reason there is what forces the
// migration, and the DB can never accept a value the union doesn't have.

export const reaction = pgTable(
  "reaction",
  {
    targetKind: text("target_kind").notNull(),
    /** The PUBLIC id of the target (`chat_message` uses `publishedChatId:seq`). */
    targetId: text("target_id").notNull(),
    emoji: text().notNull(),
    userId: text("user_id").notNull(),
    at: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    // The PK *is* the one-per-emoji-per-user rule (decision 17) — a double tap
    // conflicts instead of double-counting, so the invariant is structural
    // rather than something every write path has to remember.
    primaryKey({ columns: [table.targetKind, table.targetId, table.emoji, table.userId] }),
    // Reads are always "this target's counts" + "this viewer's own rows", and
    // both filter on the PK's leading two columns — which the PK index already
    // serves. No extra index (the §4 `(target_kind, target_id)` index would be a
    // strict prefix duplicate); EXPLAIN'd at 200k rows, index-only scan.
    check("reaction_target_kind", sql.raw(`target_kind IN (${sqlList(REACTION_TARGET_KINDS)})`)),
    // General reactions on any target; negatives only on the one kind that
    // offers them (types.ts `reactionsFor`) — a 😡 on a portrait is refused
    // here, not just at the API.
    check(
      "reaction_emoji",
      sql.raw(
        `emoji IN (${sqlList(GENERAL_REACTIONS)}) OR (target_kind = '${NEGATIVE_REACTION_TARGET}' AND emoji IN (${sqlList(NEGATIVE_REACTIONS)}))`,
      ),
    ),
  ],
);

export const contentReport = pgTable(
  "content_report",
  {
    id: text().primaryKey().notNull(),
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    /** No FK: a report must outlive the reporter's account (the queue keeps its
     *  trail; §5 account deletion never erases moderation history). */
    reporterUserId: text("reporter_user_id").notNull(),
    reason: text().notNull(),
    /** Free text, only offered behind "Other" — capped by zod at the route. */
    note: text(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    // Written by the slice-7 queue; unread until then.
    resolvedAt: bigint("resolved_at", { mode: "number" }),
    resolvedBy: text("resolved_by"),
    resolution: text(),
  },
  (table) => [
    // The slice-7 queue groups by (target_kind, target_id) — J2, one row per item.
    index("content_report_target_idx").on(table.targetKind, table.targetId),
    check("content_report_target_kind", sql.raw(`target_kind IN (${sqlList(REPORT_TARGET_KINDS)})`)),
    check("content_report_reason", sql.raw(`reason IN (${sqlList(REPORT_REASONS)})`)),
  ],
);

// ── Community slice 4b — comments (architecture §4).
//
// Polymorphic like reaction/content_report: ONE table for every commentable
// surface (chat now, character + image in slice 5). Threading is ONE level —
// `parent_id` may only point at a root comment, enforced server-side in
// comments.ts (a CHECK can't express "the parent's parent is null"), so a reply
// to a reply flattens under the same parent instead of nesting forever.
//
// Not screened (§10.1: comments/bios/reactions are high-volume, small blast
// radius, report-driven) and never physically deleted: removal is a tombstone so
// a removed root keeps its slot and its replies stay readable (§1.3).
export const comment = pgTable(
  "comment",
  {
    id: text().primaryKey().notNull(),
    targetKind: text("target_kind").notNull(),
    /** The target's PUBLIC id (never a private row id). */
    targetId: text("target_id").notNull(),
    /** Humane URL alias (short-id.ts): the [id] segment of
     *  /api/community/comments/[id]. The UUID PK stays the internal key
     *  (parent_id points at it); resolution is author-scoped on the delete door,
     *  so a foreign ref 404s exactly like an unknown one. */
    shortId: text("short_id").notNull(),
    /** No FK, nullable: a comment survives its author's account deletion, with
     *  attribution flattened to "deleted user" at read time (§1.3). */
    userId: text("user_id"),
    body: text().notNull(),
    /** One level max — a root comment has NULL; a reply points at a root. */
    parentId: text("parent_id"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    removedAt: bigint("removed_at", { mode: "number" }),
    removedKind: text("removed_kind"),
  },
  (table) => [
    uniqueIndex("comment_short_id_uq").on(table.shortId),
    // The one read: a target's whole thread, newest-or-oldest first. Covers both
    // sorts and the count (EXPLAIN'd at 200k rows — index scan, no sort node).
    index("comment_target_idx").on(table.targetKind, table.targetId, table.createdAt),
    // Reply lookup when a root is removed/deleted, and the one-level check.
    // Self-reference: a reply hangs off its root. CASCADE, because a thread
    // whose root is gone is not a thread — and the one-level rule (enforced by
    // the check below) means the cascade can never be deeper than one hop.
    foreignKey({
      columns: [table.parentId],
      foreignColumns: [table.id],
      name: "comment_parent_fkey",
    }).onDelete("cascade"),
    index("comment_parent_idx").on(table.parentId).where(sql`parent_id IS NOT NULL`),
    // Isolation reads filter on user_id (the author's own comments, and the
    // account-deletion sweep); it was the one user-keyed column here with no
    // index behind it.
    index("comment_user_idx").on(table.userId),
    check("comment_target_kind", sql.raw(`target_kind IN (${sqlList(COMMENT_TARGET_KINDS)})`)),
    check("comment_removed_kind", sql.raw(`removed_kind IS NULL OR removed_kind IN (${KINDS})`)),
    check("comment_removed_pair", sql`(removed_at IS NULL) = (removed_kind IS NULL)`),
    // A comment can never be its own parent (the cheap half of the one-level
    // rule the DB *can* express).
    check("comment_parent_not_self", sql`parent_id IS NULL OR parent_id <> id`),
  ],
);

// ── Community slice 5c — published images (architecture §3.3).
//
// The gallery publication of ONE generated image. The bytes are NOT copied: they
// stay the single content-addressed R2 object the private `generated_image` row
// already points at, and `hash` is duplicated here so serving, the CDN purge and
// the unreferenced-blob check never need the private row (which the publisher may
// delete out from under the publication — §10.3 makes only version avatars
// undeletable). Publishing does NOT re-screen: images are screened at GENERATION
// (§10.1), so the verdict is copied here as the slice-7 queue's trail, exactly as
// published_persona_version does for personas.
//
// Two additive deltas vs. §3.3, recorded in architecture.md §3.3:
//   • `publisher_user_id` is NOT NULL — images are always attributed in v1 (no
//     anonymous toggle, character wireframe §05), and account deletion tombstones
//     the row like every other published_* table rather than nulling attribution;
//   • `hash` + `screen_verdict` + `source_character_lineage_id` are stored, for
//     the reasons above (serving without the private row, the §10.1 trail, and
//     the studio's "already published" state).
export const publishedImage = pgTable(
  "published_image",
  {
    publicId: text("public_id").primaryKey().notNull(),
    // No FK: §10.3 lets the publisher delete the private image, and the
    // publication (with its comments and reactions) must outlive it.
    sourceImageId: text("source_image_id").notNull(),
    publisherUserId: text("publisher_user_id").notNull(),
    /** The catalog id of the character page this lands on — resolved server-side
     *  from the image's subject lineage, never taken from the client. */
    characterPublicId: text("character_public_id").notNull(),
    /** The image's own subject lineage, kept so the studio can show "published"
     *  per image without a join back through the catalog. */
    sourceCharacterLineageId: text("source_character_lineage_id").notNull(),
    /** sha256 of the bytes = the R2 key (see the header note). */
    hash: text().notNull(),
    /** Copied from the generation-time classifier — displayed, never chosen. */
    explicit: boolean().notNull(),
    screenVerdict: text("screen_verdict").notNull(),
    /** A4 curation (decision 19): the CHARACTER's creator can hide an image from
     *  the character page only. It survives everywhere else — the gallery and the
     *  publisher's profile — because the page reflects the creator's taste and
     *  nobody's work is destroyed. Reversible, unlike every other removal here. */
    hiddenByCharacterCreator: boolean("hidden_by_character_creator").notNull().default(false),
    viewCount: integer("view_count").notNull().default(0),
    publishedAt: bigint("published_at", { mode: "number" }).notNull(),
    removedAt: bigint("removed_at", { mode: "number" }),
    removedKind: text("removed_kind"),
  },
  (table) => [
    // One publication per generated image, forever — a tombstoned publication
    // 409s on republish, the same permanence published_chat_source_idx enforces.
    uniqueIndex("published_image_source_idx").on(table.sourceImageId),
    // The character page's gallery read (the hot one) — partial on the predicate
    // it always carries, like published_chat_character_idx.
    index("published_image_character_idx")
      .on(table.characterPublicId, table.publishedAt)
      .where(sql`removed_at IS NULL`),
    // The profile's images tab, and the account-deletion tombstone sweep.
    index("published_image_publisher_idx")
      .on(table.publisherUserId, table.publishedAt)
      .where(sql`removed_at IS NULL`),
    // /img/[hash]'s public branch + the unreferenced-blob check before a purge.
    index("published_image_hash_idx").on(table.hash),
    // The GLOBAL gallery (slice 6c): every other index here leads with a
    // scoping column, so "the newest live images, platform-wide" could use none
    // of them and seq-scanned + sorted the whole table. Partial on the same
    // liveness predicate the feed always carries, so it stays small.
    index("published_image_live_recent_idx")
      .on(table.publishedAt)
      .where(sql`removed_at IS NULL`),
    check("published_image_removed_kind", sql.raw(`removed_kind IS NULL OR removed_kind IN (${KINDS})`)),
    check("published_image_removed_pair", sql`(removed_at IS NULL) = (removed_kind IS NULL)`),
    check("published_image_verdict", sql.raw(`screen_verdict IN (${STORED_VERDICTS})`)),
  ],
);

// ── Community slice 6a — favorites + view counting (architecture §4). ─────────

// A favorite is the PRIVATE twin of a reaction: same polymorphic shape, opposite
// visibility rules. Nothing here is ever counted in public, nobody is notified,
// and every read is `user_id`-scoped — so unlike `reaction`, this table's
// leading PK column is the USER, not the target. That ordering is the invariant
// made structural: a "how many people favorited X" query would have to scan the
// whole table, which is exactly the query Epic G says must not exist.
export const favorite = pgTable(
  "favorite",
  {
    userId: text("user_id").notNull(),
    targetKind: text("target_kind").notNull(),
    /** The target's PUBLIC id — same id space as reaction/comment/report. */
    targetId: text("target_id").notNull(),
    at: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    // One save per (user, target); a double-tap conflicts instead of duplicating.
    primaryKey({ columns: [table.userId, table.targetKind, table.targetId] }),
    // The /favorites tab read: this user's rows of one kind, newest first. The
    // PK's leading pair serves the lookup but not the order, so the DESC sort
    // rides here (EXPLAIN'd at 200k rows — rule 14).
    index("favorite_user_recent_idx").on(table.userId, table.targetKind, table.at),
    check("favorite_target_kind", sql.raw(`target_kind IN (${sqlList(FAVORITE_TARGET_KINDS)})`)),
  ],
);

// The §4 view-count dedupe table: one row per (target, viewer) FOREVER, with
// `at` = the last view that was actually counted. The 24 h window is enforced by
// the write's `ON CONFLICT … DO UPDATE … WHERE at < cutoff` — so a repeat view
// inside the window updates nothing and returns no row, and the counter bump is
// keyed off that. One statement, no read-then-write race.
//
// `viewer_hash` is `u:<userId>` for a signed-in viewer and `ip:<salted hash>`
// for a logged-out one (never a raw IP — it is PII, and the counter has no need
// to name anyone). Rows are prunable: deleting one older than the window only
// lets that viewer be counted again, which is what would have happened anyway.
export const entityView = pgTable(
  "entity_view",
  {
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    viewerHash: text("viewer_hash").notNull(),
    at: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.targetKind, table.targetId, table.viewerHash] }),
    // The prune sweep's only query ("everything older than the window").
    index("entity_view_at_idx").on(table.at),
    check("entity_view_target_kind", sql.raw(`target_kind IN (${sqlList(VIEW_TARGET_KINDS)})`)),
  ],
);

// ── Community slice 6b — the notification inbox (architecture §4, Epic E). ────
//
// AGGREGATED by construction: the unique index below is partial on
// `read_at IS NULL`, so there is at most ONE OPEN row per
// (recipient, kind, target) and a repeat event bumps `count`/`last_actor_at`
// instead of appending. Reading closes the row, so the next event opens a fresh
// one — that is the whole lifecycle, and it lives in the index rather than in
// any write path's memory.
//
// One additive delta vs. §4's column list, recorded in architecture.md §4:
// `last_actor_user_id`. §4 says "no actor ids stored for `reacted`" (decision
// 17), which only means something if the other kinds DO name their actor — the
// wireframe's rows are "@rin commented…", "@lio forked your chat…". It is
// nullable and left NULL for exactly two cases: `reacted` (decision 17) and an
// ANONYMOUS publisher (a fork published anonymously must not out its author in
// the source author's inbox — §11 / ToS §5).
export const notification = pgTable(
  "notification",
  {
    id: text().primaryKey().notNull(),
    /** The RECIPIENT. Every read in notifications.ts is scoped by it (rule 6). */
    userId: text("user_id").notNull(),
    kind: text().notNull(),
    /** Polymorphic over the master union — `content_removed` can point at any
     *  of the seven kinds, so this CHECK is the master list, not a subset. */
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    /** Events folded into this row (1 on creation). Counts EVENTS, not people:
     *  with no actor id on `reacted` there is nobody to de-duplicate by, which
     *  is why the rendered copy says "3 new reactions", never "3 people". */
    count: integer().notNull().default(1),
    /** No FK: an actor's account deletion must not delete someone else's inbox
     *  row (attribution flattens to "Someone" at read time, like every other
     *  attribution join). NULL for `reacted` + anonymous actors (see header). */
    lastActorUserId: text("last_actor_user_id"),
    /** §5's "reason category" on `content_removed` (slice 7a — an additive delta
     *  vs. §4's column list, recorded there). A COLUMN rather than a read-time
     *  join through `moderation_action.cascade`: the removed item is often a
     *  cascaded CHILD, whose id lives inside the jsonb of some other target's
     *  action row — resolving that per inbox render means a GIN index and a
     *  containment probe to reconstruct what one word can just say. NULL for
     *  every other kind. */
    reason: text(),
    lastActorAt: bigint("last_actor_at", { mode: "number" }).notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    readAt: bigint("read_at", { mode: "number" }),
  },
  (table) => [
    // The aggregation rule, as an index (§4). Partial, so read rows fall out of
    // it entirely: they neither block a new open row nor bloat the index.
    uniqueIndex("notification_open_idx")
      .on(table.userId, table.kind, table.targetKind, table.targetId)
      .where(sql`read_at IS NULL`),
    // The inbox read: this user's rows, newest event first. (The unread COUNT
    // rides notification_open_idx — same leading column, same partial predicate.)
    index("notification_user_recent_idx").on(table.userId, table.lastActorAt),
    check("notification_kind", sql.raw(`kind IN (${sqlList(NOTIFICATION_KINDS)})`)),
    check("notification_target_kind", sql.raw(`target_kind IN (${sqlList(COMMUNITY_TARGET_KINDS)})`)),
    check("notification_reason", sql.raw(`reason IS NULL OR reason IN (${sqlList(REPORT_REASONS)})`)),
  ],
);

// ── Community slice 7a — the moderation audit log (architecture §4, Epic J). ──
//
// One row per admin action (J3): what was done, to what, why, and — for a
// removal or ban — the FULL blast radius in `cascade` (every id tombstoned or
// auto-flagged by the one action, plus the CDN URLs purged). Written only by
// `src/lib/community/removal.ts`; author deletes and account deletions execute
// the same cascade matrix but write no row here — this is the ADMIN audit trail
// (an account deletion's trail is `deleted_account_audit`).
// ── L1 legal hold (legal-resilience-plan.md §4.1) ────────────────────────────
// ONE table, ONE module (src/lib/community/legal-hold.ts — no other module
// reads or writes it). `user_id` has NO foreign key: a hold must outlive the
// user row (Better Auth hard-deletes `user`). Release is a WRITE, never a
// delete — the row is the audit. `image_hash` NULL = the whole account.
export const legalHold = pgTable(
  "legal_hold",
  {
    id: text().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    imageHash: text("image_hash"),
    reason: text().notNull(),
    /** CyberTipline / Cybertip.ca / request number — never content. */
    reference: text(),
    /** Admin user id, or `system:<source>` for an automatic hold. No FK. */
    placedBy: text("placed_by").notNull(),
    placedAt: bigint("placed_at", { mode: "number" }).notNull(),
    until: bigint({ mode: "number" }).notNull(),
    releasedAt: bigint("released_at", { mode: "number" }),
    releasedBy: text("released_by"),
    /** The user's login sessions (IP, user agent) at placement, appended to by
     *  every ban/revoke under the hold BEFORE it deletes them — so the only IP
     *  records the platform has survive the "ban" step of the runbook.
     *  `HeldSessionSchema[]` (legal-hold.ts), safeParsed on read. */
    sessionSnapshot: jsonb("session_snapshot").notNull().default(sql`'[]'::jsonb`),
  },
  (table) => [
    index("legal_hold_user_active_idx").on(table.userId).where(sql`released_at IS NULL`),
    index("legal_hold_hash_active_idx").on(table.imageHash).where(sql`released_at IS NULL`),
    check("legal_hold_reason", sql.raw(`reason IN (${sqlList(LEGAL_HOLD_REASONS)})`)),
  ],
);

export const moderationAction = pgTable(
  "moderation_action",
  {
    id: text().primaryKey().notNull(),
    /** No FK: the log must survive the admin's own account deletion (§5 never
     *  erases moderation history). */
    adminUserId: text("admin_user_id").notNull(),
    action: text().notNull(),
    /** `account` (a ban's target is a user) or any content target kind. */
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    /** The closed report-reason category — also what the author's
     *  `content_removed` notification carries (§5). */
    reason: text().notNull(),
    /** zod `CascadeAuditSchema` (validators.ts) — safeParsed on read (rule 4). */
    cascade: jsonb().notNull(),
    at: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    // The queue detail's "what has been done to this item" + the dismiss/remove
    // dedupe read (7b groups actions by target, like content_report).
    index("moderation_action_target_idx").on(table.targetKind, table.targetId),
    check("moderation_action_action", sql.raw(`action IN (${sqlList(MODERATION_ACTIONS)})`)),
    check(
      "moderation_action_target_kind",
      sql.raw(`target_kind IN (${sqlList(MODERATION_TARGET_KINDS)})`),
    ),
    check("moderation_action_reason", sql.raw(`reason IN (${sqlList(REPORT_REASONS)})`)),
  ],
);
