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
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { bytea } from "./avatar";
import {
  IMAGE_SCREEN_VERDICTS,
  REMOVAL_KINDS,
  REACTION_EMOJI,
  REACTION_TARGET_KINDS,
  REPORT_REASONS,
  REPORT_TARGET_KINDS,
} from "../../lib/community/types";

// Community slice 3a — persona publishing (architecture.md §3.4).
//
// Publishing is a SNAPSHOT-COPY across the isolation boundary (§1): the private
// `persona` row stays mutable and userId-scoped; each publish freezes an
// immutable version row here. Personas have no content-addressed store, so the
// version copies its bytes (name/description/avatar) — unlike characters, which
// pin a `card_id`. Rows in these tables are NEVER physically deleted: deletion
// is a tombstone (`removed_at`/`removed_kind`) so pinned snapshots in published
// chats (slice 4) and attribution chains keep rendering.

const KINDS = REMOVAL_KINDS.map((k) => `'${k}'`).join(", ");
// A version row only exists for content that passed the publish screen — refuse
// blocks the publish entirely, so the stored verdict is allow|flag ("flag" is
// the §10.1 allow-and-flag trail the slice-7 queue will read).
const STORED_VERDICTS = IMAGE_SCREEN_VERDICTS.filter((v) => v !== "refuse")
  .map((v) => `'${v}'`)
  .join(", ");

export const publishedPersona = pgTable(
  "published_persona",
  {
    // §7.1 humane public id (~12 chars, unambiguous alphabet) — see
    // src/lib/community/public-id.ts. The PK arbitrates collisions.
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

// ── Community slice 3b — the first two SHARED social tables (architecture §4).
//
// Both are polymorphic over `CommunityTargetKind`: one table serves every
// content type, so slice 4/5 mount their kinds by adding a subject resolver, not
// another table. The CHECKs below are GENERATED from the unions in
// lib/community/types.ts — adding a kind/emoji/reason there is what forces the
// migration, and the DB can never accept a value the union doesn't have.

const sqlList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ");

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
    check("reaction_emoji", sql.raw(`emoji IN (${sqlList(REACTION_EMOJI)})`)),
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
