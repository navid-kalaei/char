import {
  pgTable,
  index,
  uniqueIndex,
  check,
  foreignKey,
  text,
  jsonb,
  boolean,
  bigint,
  integer,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { characterLineage } from "./character";
import { persona } from "./persona";
import { chat } from "./chat";
import { IMAGE_SCREEN_VERDICTS } from "../../lib/community/types";

// Community slice 2 — the private generated-image registry
// (docs/architecture/community.md §3.3, image-generator.md §3).
//
// The BYTES live in Cloudflare R2 keyed by `hash` (src/lib/images/blobs.ts);
// this table is the source of truth, the recovery index, AND the §10.2
// provenance registry: an image may only go public if its hash is a row here.
// A character avatar picked from here is a COPY under its own blob key
// (`<hash>.avatar`, §10.3), never a pointer to this row's object — so purging a
// generated image can never 404 a card's avatar.

const VERDICTS = IMAGE_SCREEN_VERDICTS.map((v) => `'${v}'`).join(", ");

export const generatedImage = pgTable(
  "generated_image",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts): the client-visible ref in /api/images/…
    // paths. The UUID PK stays the internal key (FKs, image_ids arrays);
    // resolution is userId-scoped, so a foreign ref 404s like an unknown one.
    shortId: text("short_id").notNull(),
    userId: text("user_id").notNull(),
    // Exactly one subject is set (CHECK below): generation is always rooted in a
    // character lineage or — for persona avatars — a persona (§10.2). Both FKs
    // cascade: the row is meaningless once its subject is gone.
    characterLineageId: text("character_lineage_id"),
    personaId: text("persona_id"),
    // sha256 hex of the bytes = the R2 key. NOT unique: identical bytes generated
    // by two users are two rows (ownership is per-row), one deduped object.
    hash: text().notNull(),
    modelId: text("model_id").notNull(),
    // The FINAL user-approved prompt (post-wand). The catalog's quality prefix and
    // default negatives are applied server-side and deliberately NOT stored here.
    prompt: text().notNull(),
    // The words the USER typed, and the only prompt the owner is shown back
    // (VT-100): `prompt` above is what the renderer and the screen saw — the
    // subject anchor or the studio's composed booru string, which stays
    // server-side. NULL when there were no user words (a portrait written from
    // the card) or the row predates the column; the viewer then shows no prompt.
    userPrompt: text("user_prompt"),
    negative: text(),
    // { checkpoint, width, height, steps, guidance, sampler, seed } as generated —
    // zod-parsed on read (fragility rule 4), never `as T`.
    params: jsonb().notNull(),
    // Stamped from the screen verdict, never a user toggle (decision 15).
    explicit: boolean().notNull(),
    screenVerdict: text("screen_verdict").notNull(),
    screenReason: text("screen_reason"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    // Where in a chat this image was asked for: the chat and the index of the
    // message its result card sits under. The chat page rebuilds its in-thread
    // cards from this on reload — before 0096 a card was session-only React
    // state and a refresh dropped it. NULL for every non-chat origin (studio,
    // portraits, avatars). SET NULL on chat delete: the image stays in the
    // library, it just stops being anchored anywhere.
    chatId: text("chat_id"),
    anchorIndex: integer("anchor_index"),
  },
  (table) => [
    uniqueIndex("generated_image_short_id_uq").using("btree", table.shortId.asc().nullsLast()),
    // The provenance lookup (`hash` + `user_id`) and the /img/[hash] serving read.
    // Hash is high-cardinality, so one index on it covers both.
    index("generated_image_hash_idx").using("btree", table.hash.asc().nullsLast()),
    // The slice-2c LISTING read: a user's own images, newest first, optionally
    // narrowed to one subject. Without it that query seq-scans the whole table at
    // realistic scale (verified: Seq Scan, 200k rows, ~20 ms — fragility rule 14);
    // with it the leading `user_id` equality plus the DESC ordering makes it an
    // index scan that also satisfies the sort. Deliberately NOT per-subject: a
    // single user's image count is small, so filtering the user's slice in memory
    // is cheaper than a second index to maintain.
    index("generated_image_user_created_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.createdAt.desc().nullsLast(),
    ),
    foreignKey({
      columns: [table.characterLineageId],
      foreignColumns: [characterLineage.id],
      name: "generated_image_character_lineage_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.personaId],
      foreignColumns: [persona.id],
      name: "generated_image_persona_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.chatId],
      foreignColumns: [chat.id],
      name: "generated_image_chat_id_fkey",
    }).onDelete("set null"),
    // Exactly one subject — the §10.2 rooting invariant, enforced by the DB so no
    // future write path can produce an unrooted image.
    check(
      "generated_image_one_subject",
      sql`(character_lineage_id IS NULL) <> (persona_id IS NULL)`,
    ),
    check("generated_image_verdict", sql.raw(`screen_verdict IN (${VERDICTS})`)),
  ],
);

// The durable render task (novita-outage-2026-08-28.md §6.2, runpod-image-
// generation.md §3.3): a provider job id that outlives the HTTP request. Written
// the moment the provider returns an id; when the request's deadline passes the
// row goes `pending` and the reconcile-tick sweeper (images/render-tasks.ts)
// finishes the job — store → screen → record → settle — or releases the hold.
// Everything the delivery tail needs is denormalized here so the sweeper never
// depends on request state that died with the request.
export const IMAGE_RENDER_TASK_STATUSES = ["running", "pending", "delivered", "failed", "expired"] as const;
export type ImageRenderTaskStatus = (typeof IMAGE_RENDER_TASK_STATUSES)[number];
const TASK_STATUSES = IMAGE_RENDER_TASK_STATUSES.map((s) => `'${s}'`).join(", ");
/** Which caller owns the delivered image — the sweeper dispatches on it.
 *  `creator_build` = a cast member's FIRST portrait (platform-paid, so the row
 *  carries no reserve): the build hands the job off rather than cancelling it,
 *  because a cancelled render throws away the worker cold start and its retry
 *  pays for another one. `portrait_batch` = the same bargain for a "↻ 2 more"
 *  tap (2026-09-10): also a detached queue runner with nobody on the other end
 *  of an HTTP response, and it was left behind by the 2026-09-07 handoff — a
 *  cold endpoint ate its 90 s and both candidates were cancelled for nothing. */
export const IMAGE_RENDER_TASK_ORIGINS = ["images", "studio_turn", "creator_build", "portrait_batch"] as const;
export type ImageRenderTaskOrigin = (typeof IMAGE_RENDER_TASK_ORIGINS)[number];
const TASK_ORIGINS = IMAGE_RENDER_TASK_ORIGINS.map((s) => `'${s}'`).join(", ");

export const imageRenderTask = pgTable(
  "image_render_task",
  {
    id: text().primaryKey().notNull(),
    /** The client-visible task ref (short-id.ts); userId-scoped on read. */
    shortId: text("short_id").notNull(),
    provider: text().notNull(),
    /** The provider's job id (Runpod job id). */
    taskId: text("task_id").notNull(),
    endpointId: text("endpoint_id").notNull(),
    userId: text("user_id").notNull(),
    modelId: text("model_id").notNull(),
    /** NULL = platform-paid (no wallet hold to settle or release). */
    reserveId: text("reserve_id"),
    characterLineageId: text("character_lineage_id"),
    personaId: text("persona_id"),
    /** ImageRenderTaskOrigin — who gets told on delivery. */
    origin: text().notNull(),
    /** studio_turn → the turn's internal id. */
    originRef: text("origin_ref"),
    sessionId: text("session_id"),
    flowId: text("flow_id").notNull(),
    flowName: text("flow_name"),
    prompt: text().notNull(),
    /** generated_image.user_prompt, carried to a late (sweeper) delivery. */
    userPrompt: text("user_prompt"),
    negative: text(),
    /** GeneratedImageParams — exactly what the generated_image row will record. */
    params: jsonb().notNull(),
    /** ImageRenderTaskStatus. */
    status: text().notNull(),
    attempts: integer().default(0).notNull(),
    /** Sweeper lease: next time this row may be polled (NULL once terminal). */
    nextPollAt: bigint("next_poll_at", { mode: "number" }),
    /** generated_image.id once delivered. */
    imageId: text("image_id"),
    /** Last classified failure, for the task read + the operator. */
    error: text(),
    submittedAt: bigint("submitted_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
    /** generated_image.chat_id / anchor_index, carried to a late (sweeper) delivery. */
    chatId: text("chat_id"),
    anchorIndex: integer("anchor_index"),
  },
  (table) => [
    uniqueIndex("image_render_task_short_id_uq").using("btree", table.shortId.asc().nullsLast()),
    uniqueIndex("image_render_task_provider_task_uq").using(
      "btree",
      table.provider.asc().nullsLast(),
      table.taskId.asc().nullsLast(),
    ),
    // The sweeper's lease read: open rows by due time. Partial, so terminal rows
    // (the vast majority over time) never enter it.
    index("image_render_task_open_idx")
      .using("btree", table.nextPollAt.asc().nullsLast())
      .where(sql`status IN ('running', 'pending')`),
    // The task read (`GET /api/images/tasks/[ref]`) and the footprint wipe.
    index("image_render_task_user_idx").using("btree", table.userId.asc().nullsLast()),
    foreignKey({
      columns: [table.characterLineageId],
      foreignColumns: [characterLineage.id],
      name: "image_render_task_character_lineage_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.personaId],
      foreignColumns: [persona.id],
      name: "image_render_task_persona_id_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.chatId],
      foreignColumns: [chat.id],
      name: "image_render_task_chat_id_fkey",
    }).onDelete("set null"),
    check("image_render_task_one_subject", sql`(character_lineage_id IS NULL) <> (persona_id IS NULL)`),
    check("image_render_task_status", sql.raw(`status IN (${TASK_STATUSES})`)),
    check("image_render_task_origin", sql.raw(`origin IN (${TASK_ORIGINS})`)),
  ],
);
