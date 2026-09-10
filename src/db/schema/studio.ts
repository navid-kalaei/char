import { sql } from "drizzle-orm";
import {
  pgTable,
  index,
  check,
  foreignKey,
  unique,
  uniqueIndex,
  primaryKey,
  text,
  integer,
  jsonb,
  bigint,
  boolean,
} from "drizzle-orm/pg-core";
import { characterLineage } from "./character";
import { generatedImage } from "./images";
import { STUDIO_TURN_STATUSES } from "../../lib/studio/studio-schema";

const TURN_STATUSES = STUDIO_TURN_STATUSES.map((s) => `'${s}'`).join(", ");

// studio.ts — the chat-driven image Studio (docs/architecture/studio.md).
//
// A studio SESSION is a per-character conversation with the prompt-writing
// assistant; each TURN is one user message plus everything the server derived
// from it (assistant reply, hidden image prompt, generated image ids). Sessions
// mirror chat structurally (relational rows + advisory-lock writes) because
// turns are appended to concurrently by N parallel per-image requests, and the
// zero-balance queue leases turn rows directly.
//
// Invariant: deleting a session deletes the THREAD only. `studio_turn.image_ids`
// deliberately carries no FK to generated_image — the images and the per-character
// library always survive session deletion. (Deleting the CHARACTER cascades both
// sessions and images, which is consistent: the subject itself is gone.)

export const studioSession = pgTable(
  "studio_session",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts) — the [sessionRef] segment of
    // /studio/[characterRef]/[sessionRef]. UUID URLs 404 (owner rule).
    shortId: text("short_id").notNull(),
    userId: text("user_id").notNull(),
    characterLineageId: text("character_lineage_id").notNull(),
    title: text().default("").notNull(),
    // A manual rename locks the title: auto-titling (first user message) must
    // never overwrite what the user typed.
    titleLocked: boolean("title_locked").default(false).notNull(),
    // One-time gate for the low-balance inline aside: stamped when the aside is
    // delivered so the session never nags twice.
    lowBalanceWarnedAt: bigint("low_balance_warned_at", { mode: "number" }),
    // The session-list thumbnail's preferred source (slice 5, "best image"):
    // the last image the user deliberately selected on the canvas for THIS
    // session. NO FK (mirrors image_ids) — a deleted/refused image just fails
    // to resolve a hash at read time, and the list falls back to "latest".
    lastSelectedImageId: text("last_selected_image_id"),
    // The LLM lore-hook opener (slice 5): generated once, lazily, on first
    // visit to an empty thread. Null = not yet generated (or generation
    // failed) — the client renders its own deterministic fallback text.
    openerText: text("opener_text"),
    // A trait change the user asked for IN THIS SESSION ("give her silver
    // hair"): a VisualIdentity patch layered over the character's pinned
    // record for every later turn of this session, and nowhere else — the
    // Studio explores, it never edits the character. NULL = no override.
    visualOverride: jsonb("visual_override"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    // Nullable pointers into the image store, so SET NULL rather than cascade:
    // deleting the image the canvas last showed must not take the SESSION with
    // it — the conversation that produced it is the thing worth keeping.
    foreignKey({
      columns: [table.lastSelectedImageId],
      foreignColumns: [generatedImage.id],
      name: "studio_session_last_image_fkey",
    }).onDelete("set null"),
    uniqueIndex("studio_session_short_id_uq").on(table.shortId),
    index("studio_session_user_char_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.characterLineageId.asc().nullsLast(),
    ),
    // "Last thing you worked on" — resume ordering across all characters.
    index("studio_session_user_updated_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.updatedAt.desc().nullsLast(),
    ),
    foreignKey({
      columns: [table.characterLineageId],
      foreignColumns: [characterLineage.id],
      name: "studio_session_lineage_fkey",
    }).onDelete("cascade"),
  ],
);

export const studioTurn = pgTable(
  "studio_turn",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts): the [turnId] segment of
    // /api/studio/turns/[turnId]/images. The UUID PK stays the internal key;
    // resolution is userId-scoped, so a foreign ref 404s like an unknown one.
    shortId: text("short_id").notNull(),
    sessionId: text("session_id").notNull(),
    // Denormalized from the session: isolation scoping, the queue lease, and
    // test-footprint wipes all key on user_id without a join.
    userId: text("user_id").notNull(),
    seq: integer().notNull(),
    userText: text("user_text").notNull(),
    /** StudioTurnStatus — "queued" | "ready" | "declined" | "failed". */
    status: text().notNull(),
    /** StudioAssistantBlob (studio-schema.ts) — { reply, chips, decline, lowBalanceAside }. */
    assistant: jsonb(),
    // SERVER-ONLY: the derived generation prompt. Never serialized to the client
    // (the product hides raw prompts); the per-image endpoint reads it here.
    imagePrompt: text("image_prompt"),
    modelId: text("model_id"),
    /** StudioOrientation | null — assistant-chosen framing ("make it landscape"). */
    orientation: text(),
    // SERVER-ONLY cluster continues: the ↪ Reference (img2img) init image — an
    // owned generated_image id, validated at turn create AND re-resolved at
    // generation time (NO FK, like image_ids: the image may be deleted first;
    // that fails the generation cleanly, never the row). The wire carries only
    // a derived { id, url } pair the client already knows.
    referenceImageId: text("reference_image_id"),
    imagesRequested: integer("images_requested").default(0).notNull(),
    /** generated_image ids, in delivery order. NO FK — images outlive the thread. */
    imageIds: jsonb("image_ids").default([]).notNull(),
    /** StudioTurnFailure[] — [{code, at}], capped in code; renders in-thread. */
    failures: jsonb().default([]).notNull(),
    // Zero-balance queue fields (status='queued' rows only): the webhook pulls
    // nextAttemptAt to "now" when a payment credits; the runner leases due rows.
    attempts: integer().default(0).notNull(),
    nextAttemptAt: bigint("next_attempt_at", { mode: "number" }),
    // The runner that owns this row, as a deadline (audit ST-F4): set on lease,
    // cleared when the run exits. A payment kick pulls next_attempt_at to now
    // ONLY for unleased rows, so a webhook landing mid-derive on one replica
    // cannot hand the same turn to a second one. Also what the wire's
    // `filling` reads while the runner renders a fired turn's images.
    leasedUntil: bigint("leased_until", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    // `reference_image_id` deliberately carries NO foreign key, and adding one
    // is a mistake this comment exists to prevent. A dangling reference is
    // MEANINGFUL STATE — "the image you picked is gone" — which the generator
    // detects to fail the turn as `generation_failed` and charge nothing.
    // SET NULL would erase that signal and silently downgrade an img2img turn
    // into a text-only one, changing what the user asked for; RESTRICT would
    // stop them deleting their own image. Asserted by `test:studio`
    // ("the referenced image deletes normally (no FK holds it)").
    uniqueIndex("studio_turn_short_id_uq").on(table.shortId),
    unique("studio_turn_session_seq_key").on(table.sessionId, table.seq),
    index("studio_turn_session_idx").using(
      "btree",
      table.sessionId.asc().nullsLast(),
    ),
    index("studio_turn_user_idx").using("btree", table.userId.asc().nullsLast()),
    // The queue runner's lease scan — partial so it only ever touches queued rows.
    index("studio_turn_queue_lease_idx")
      .on(table.status, table.nextAttemptAt)
      .where(sql`${table.status} = 'queued'`),
    check("studio_turn_status", sql.raw(`status IN (${TURN_STATUSES})`)),
    foreignKey({
      columns: [table.sessionId],
      foreignColumns: [studioSession.id],
      name: "studio_turn_session_fkey",
    }).onDelete("cascade"),
  ],
);

// Per-character active-session pointer (mirror of chat_active): which session a
// return visit to /studio/[characterRef] resumes.
export const studioActive = pgTable(
  "studio_active",
  {
    userId: text("user_id").notNull(),
    characterLineageId: text("character_lineage_id").notNull(),
    sessionId: text("session_id").notNull(),
  },
  (table) => [
    // A pointer table: a row that outlives either end is garbage, and the same
    // shape on `chat_active` had leaked seven rows before its cascade existed.
    foreignKey({
      columns: [table.sessionId],
      foreignColumns: [studioSession.id],
      name: "studio_active_session_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.characterLineageId],
      foreignColumns: [characterLineage.id],
      name: "studio_active_character_fkey",
    }).onDelete("cascade"),
    primaryKey({
      columns: [table.userId, table.characterLineageId],
      name: "studio_active_pkey",
    }),
  ],
);
