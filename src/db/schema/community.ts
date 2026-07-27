import {
  pgTable,
  primaryKey,
  uniqueIndex,
  check,
  foreignKey,
  text,
  integer,
  bigint,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { bytea } from "./avatar";
import { IMAGE_SCREEN_VERDICTS, REMOVAL_KINDS } from "../../lib/community/types";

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
