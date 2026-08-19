import {
  pgTable,
  index,
  uniqueIndex,
  check,
  foreignKey,
  text,
  integer,
  jsonb,
  bigint,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { characterLineage } from "./character";
import { sqlList } from "./check-lists";
import {
  CREATOR_BUILD_STATUSES,
  CREATOR_CHARGE_STATES,
  CREATOR_DEAL_STATUSES,
  CREATOR_PORTRAIT_BATCH_STATUSES,
  CREATOR_SUGGESTION_STATUSES,
  type CreatorBuildSections,
  type CreatorBuildStatus,
  type CreatorChargeState,
  type CreatorDealStatus,
  type CreatorPortraitBatchStatus,
  type CreatorSuggestionStatus,
} from "../../lib/characters/creator-schema";

// creator-store.ts — Character Creator v2's data layer (design handoff
// docs/design_handoff_character_creator/, wireframe sections 01 / 02 / 05b).
//
// Three tables and one rule: the IDEA is the root of everything. A character
// built in the creator remembers which idea (and which suggestion) it came
// from, which is what makes "the cast" a GROUP BY rather than a fourth table —
// and what makes the idea a permanent shelf you can grow forever.
//
// Deliberately NOT here: character versioning. `character_lineage` +
// `character_lineage_history` already are the snapshot chain (character.ts);
// the creator adds provenance and build state beside them, never a second copy.

export const creatorIdea = pgTable(
  "creator_idea",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts) — the [ideaRef] every creator URL and API
    // path carries. The UUID PK stays internal (owner rule: UUID URLs don't
    // resolve on private surfaces).
    shortId: text("short_id").notNull(),
    userId: text("user_id").notNull(),
    // The user's sentence, VERBATIM (whitespace-trimmed only) — never rewritten,
    // never regenerated. It is BOTH the content and the identity: the unique
    // index below is what makes re-typing an old sentence REOPEN that idea
    // instead of forking a twin. "" is a legitimate value (pure inspiration
    // mode), and one empty idea per user is exactly the right answer.
    text: text().notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    // Bumped on every reopen. The shelf sorts by this, so for an idea nobody
    // reopens it IS "newest first", and the one you're actually working on rises
    // to the top instead of sinking under ideas you typed once.
    lastOpenedAt: bigint("last_opened_at", { mode: "number" }).notNull(),
  },
  (table) => [
    uniqueIndex("creator_idea_short_id_uq").on(table.shortId),
    // The create-or-reopen key. A unique index (not a SELECT-then-INSERT) so the
    // reopen is one atomic `ON CONFLICT DO UPDATE` — two tabs submitting the same
    // sentence can never mint twins.
    uniqueIndex("creator_idea_user_text_uq").on(table.userId, table.text),
    // The shelf read: one user's ideas, NEWEST FIRST (§01 — literally createdAt;
    // reopening must not reshuffle the shelf, so lastOpenedAt is recorded but
    // never ordered on, and therefore never indexed).
    index("creator_idea_user_created_idx").on(
      table.userId.asc().nullsLast(),
      table.createdAt.desc().nullsLast(),
    ),
  ],
);

/**
 * One dealt concept: name, hook line, blurb, 2-3 flavor tags. Suggestions carry
 * NO portrait by design — nothing is rendered (or spent) until a card is picked.
 *
 * Rows are never deleted by the product: `skipped` is the pick-rate signal, and
 * `dropped_dup` is the audit trail for silent dedupe. "Never reshown in-session"
 * is therefore a read filter, not a delete.
 */
export const creatorSuggestion = pgTable(
  "creator_suggestion",
  {
    id: text().primaryKey().notNull(),
    ideaId: text("idea_id").notNull(),
    // Denormalized from the idea: isolation scoping (fragility rule 6) and the
    // test-footprint wipe both key on user_id without a join. Same reason
    // studio_turn carries one.
    userId: text("user_id").notNull(),
    name: text().notNull(),
    /** The italic you↔character angle; later seeds the scenario field. */
    hook: text().notNull(),
    blurb: text().notNull(),
    /** string[] — the 2-3 flavor chips (suggestionTagsSchema on read). */
    tags: jsonb().$type<string[]>().default([]).notNull(),
    /** CreatorSuggestionStatus — dealt | picked | skipped | dropped_dup. */
    status: text().$type<CreatorSuggestionStatus>().notNull(),
    /** When this card was last skipped. The STATUS is the permanent pick-rate
     *  signal; this timestamp is only how long the card stays out of the deck —
     *  "not shown again this session" (§02) is a window, not a deletion. NULL for
     *  a card that has never been skipped. */
    skippedAt: bigint("skipped_at", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    // The Suggestions screen reads one idea's cards in deal order.
    index("creator_suggestion_idea_idx").on(
      table.ideaId.asc().nullsLast(),
      table.createdAt.asc().nullsLast(),
    ),
    index("creator_suggestion_user_idx").on(table.userId),
    foreignKey({
      columns: [table.ideaId],
      foreignColumns: [creatorIdea.id],
      name: "creator_suggestion_idea_fkey",
    }).onDelete("cascade"),
    check(
      "creator_suggestion_status",
      sql.raw(`status IN (${sqlList(CREATOR_SUGGESTION_STATUSES)})`),
    ),
    check("creator_suggestion_tags_arr", sql`jsonb_typeof(tags) = 'array'::text`),
  ],
);

/**
 * ONE batch of suggestions ("deal one hand"). The row IS the queue — status
 * 'queued' + next_attempt_at + the partial lease index, no separate job table
 * (the `studio_turn` pattern; leased FOR UPDATE SKIP LOCKED, so a fleet needs no
 * advisory lock and a restart mid-deal resumes instead of stranding the batch).
 *
 * It is also the answer to three questions nothing else can answer: "are more
 * cards coming?" (the client's poll gate), "is this idea already dealing?" (the
 * partial unique index below — the double-tap guard), and "what ceiling was this
 * batch authorized at?" (`cap`, frozen at enqueue, so changing the sticky
 * setting mid-deal can't retroactively widen a batch's spend).
 *
 * Money does NOT live here: each card is independently reserved and settled
 * against the wallet, so `dealt` is a display/audit tally, never the bill.
 */
export const creatorDeal = pgTable(
  "creator_deal",
  {
    id: text().primaryKey().notNull(),
    // Denormalized from the idea, like the two tables above: the runner leases a
    // row before it has an idea in hand, and every wallet call needs the owner.
    userId: text("user_id").notNull(),
    ideaId: text("idea_id").notNull(),
    /** CreatorDealStatus — queued (incl. actively dealing) | done | failed. */
    status: text().$type<CreatorDealStatus>().notNull(),
    /** The user's sticky cap at enqueue time — the ceiling, never a promise. */
    cap: integer().notNull(),
    /** Catalog model resolved from the user's task binding at ENQUEUE — frozen
     *  so a rebind or catalog edit mid-queue can't change what a queued hand
     *  runs. NULL (no binding / pre-freeze rows) = the admin pin at run time. */
    modelId: text("model_id"),
    /** Flat per-card price quoted at ENQUEUE, µUSD (SUGGESTION_PRICES_MICRO
     *  entry for `model_id`) — frozen: the quote the user saw is the price every
     *  card of this hand settles at, whatever the map says later. NULL =
     *  SUGGESTION_PRICE_MICRO (legacy rows). */
    priceMicro: integer("price_micro"),
    /** How many cards actually reached the user. Near-twins and failures are
     *  excluded by construction: only a settled card increments this. */
    dealt: integer().default(0).notNull(),
    attempts: integer().default(0).notNull(),
    /** Lease/wake time. NULL once terminal, which is also what keeps the partial
     *  lease index tiny. */
    nextAttemptAt: bigint("next_attempt_at", { mode: "number" }),
    /** Why nothing could be dealt — classified, never a raw provider string. */
    failure: text(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    // ONE live deal per idea. This is not an optimization — it IS the double-tap
    // guard (a second tap can't double-spend) and the per-idea isolation that
    // lets ideas deal in PARALLEL without a global lock. Partial, so finished
    // deals pile up freely: an idea can be dealt from forever.
    uniqueIndex("creator_deal_live_uq")
      .on(table.ideaId)
      .where(sql`status = 'queued'`),
    // The runner's lease scan: due queued deals, oldest wake first.
    index("creator_deal_lease_idx")
      .on(table.nextAttemptAt.asc().nullsLast())
      .where(sql`status = 'queued'`),
    index("creator_deal_user_idx").on(table.userId),
    foreignKey({
      columns: [table.ideaId],
      foreignColumns: [creatorIdea.id],
      name: "creator_deal_idea_fkey",
    }).onDelete("cascade"),
    check("creator_deal_status", sql.raw(`status IN (${sqlList(CREATOR_DEAL_STATUSES)})`)),
    check("creator_deal_cap", sql`cap > 0`),
  ],
);

/**
 * The creator's provenance + build state for ONE character. Keyed by the
 * lineage, because the lineage IS the character's identity (character.ts) — and
 * the row exists from BUILD START, which is what makes an abandoned build a
 * resumable DRAFT in the library rather than a lost tab.
 *
 * `suggestion_id` is nullable and deliberately FK-less: null is the "build my
 * idea as written" escape hatch (wireframe 02), and like every other provenance
 * pointer in this codebase it records what happened rather than enforcing that
 * the referent still exists. `idea_id` IS an FK — a build with no idea has no
 * shelf to live on.
 */
export const creatorBuild = pgTable(
  "creator_build",
  {
    lineageId: text("lineage_id").primaryKey().notNull(),
    userId: text("user_id").notNull(),
    ideaId: text("idea_id").notNull(),
    suggestionId: text("suggestion_id"),
    /** CreatorBuildStatus — draft (running OR abandoned) | ready. */
    status: text().$type<CreatorBuildStatus>().notNull(),
    /** CreatorBuildSections — per-section state + failure info (slice 3 drives
     *  it). Failures live HERE, never in `status`: a section that failed leaves
     *  everything already landed intact. */
    sections: jsonb().$type<CreatorBuildSections>().default({}).notNull(),
    // ── Slice 3: the build row IS the pipeline's queue (the creator_deal /
    // studio_turn shape — leased FOR UPDATE SKIP LOCKED, no separate job table).
    /** The flat-price hold taken by the runner before its first spend. Kept so
     *  a resumed pass settles/releases the SAME reserve it started with. */
    reserveId: text("reserve_id"),
    /** CreatorChargeState — NULL until reserved, then held → settled|refunded.
     *  `refunded` is the design's "failed = refunded and the API says so". */
    charge: text().$type<CreatorChargeState>(),
    /** Flat build price FROZEN at enqueue (µUSD) — doc item C11: the quote the
     *  user tapped is what the runner reserves AND settles, so a constant/tier
     *  change mid-queue can't move a queued build's bill. Re-frozen on a
     *  re-charging retry (economically a fresh build). NULL (legacy rows) =
     *  CREATOR_BUILD_PRICE_MICRO. */
    priceMicro: integer("price_micro"),
    /** The one-line appearance ("look line") the description stage lands —
     *  editable while queued; every portrait batch reads it at render time. */
    look: text(),
    /** Image model + seed frozen at first render, so rerolls are faithful
     *  (same checkpoint; params.seed also lands on every generated_image row). */
    portraitModelId: text("portrait_model_id"),
    portraitSeed: integer("portrait_seed"),
    /** The lorebook the Lore stage authored, and exactly which entry ids it
     *  wrote — a lore reroll replaces THOSE rows and no others (user-added or
     *  edited entries survive). `prev_lore` stashes the replaced entries so
     *  "restore previous" works for lore despite living outside the card
     *  snapshot chain. */
    loreBookId: text("lore_book_id"),
    loreEntryIds: jsonb("lore_entry_ids").$type<string[]>(),
    prevLore: jsonb("prev_lore"),
    /** The canon document the blueprint stage lands (CreatorBlueprintResult) —
     *  every expansion call and every crash-resume reads it from HERE, so a
     *  retry of one section never re-buys the blueprint. NULL = not landed yet
     *  (or a pre-rework legacy row — the runner re-derives it then). */
    blueprint: jsonb(),
    attempts: integer().default(0).notNull(),
    /** Lease/wake time. NULL = idle (nothing queued) — a failed section waits
     *  for a human retry, it does not spin. Also what keeps the partial lease
     *  index tiny. */
    nextAttemptAt: bigint("next_attempt_at", { mode: "number" }),
    /** Last time the owner's Build sheet polled this build — the "watching
     *  client tells the server" half of notification suppression (§05b). */
    watchedAt: bigint("watched_at", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    // The cast: every character from one idea, oldest-first (the grid fills in
    // build order).
    index("creator_build_idea_idx").on(
      table.ideaId.asc().nullsLast(),
      table.createdAt.asc().nullsLast(),
    ),
    index("creator_build_user_idx").on(table.userId),
    // The runner's lease scan: due builds, oldest wake first. Partial on the
    // wake column itself (not status — a ready build can still owe its
    // portrait), so idle rows never enter the index.
    index("creator_build_lease_idx")
      .on(table.nextAttemptAt.asc().nullsLast())
      .where(sql`next_attempt_at IS NOT NULL`),
    foreignKey({
      columns: [table.ideaId],
      foreignColumns: [creatorIdea.id],
      name: "creator_build_idea_fkey",
    }).onDelete("cascade"),
    // Deleting the character deletes its build row: the cast is a view of live
    // characters, so a deleted one must leave no ghost cell.
    foreignKey({
      columns: [table.lineageId],
      foreignColumns: [characterLineage.id],
      name: "creator_build_lineage_fkey",
    }).onDelete("cascade"),
    check("creator_build_status", sql.raw(`status IN (${sqlList(CREATOR_BUILD_STATUSES)})`)),
    check("creator_build_sections_obj", sql`jsonb_typeof(sections) = 'object'::text`),
    check(
      "creator_build_charge",
      sql.raw(`charge IS NULL OR charge IN (${sqlList(CREATOR_CHARGE_STATES)})`),
    ),
  ],
);

/**
 * ONE "↻ 2 more" portrait tap (wireframe §04). The row IS the queue, exactly
 * like `creator_deal`: leased FOR UPDATE SKIP LOCKED, drained by the creator
 * build loop, reaped when stale.
 *
 * The partial unique index below is the design's "one batch in flight at a time
 * per character" — a second tap while one renders inserts nothing (409), which
 * is the double-tap spend guard. Money does NOT live here: each render is an
 * ordinary user-paid image generation that reserves and settles itself, so a
 * failed render is refunded by construction (the studio's rule). `image_ids` is
 * the delivery log; every render also lands in the character's gallery via
 * `generated_image` like any other.
 */
export const creatorPortraitBatch = pgTable(
  "creator_portrait_batch",
  {
    id: text().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    lineageId: text("lineage_id").notNull(),
    /** CreatorPortraitBatchStatus — queued (incl. rendering) | done | failed. */
    status: text().$type<CreatorPortraitBatchStatus>().notNull(),
    /** Frozen at enqueue (= PORTRAIT_BATCH_SIZE): the tap's advertised count,
     *  so a future size change can't retroactively widen a queued batch. */
    requested: integer().notNull(),
    /** string[] — generated_image ids delivered so far, append-only. */
    imageIds: jsonb("image_ids").$type<string[]>().default([]).notNull(),
    attempts: integer().default(0).notNull(),
    nextAttemptAt: bigint("next_attempt_at", { mode: "number" }),
    /** Why nothing rendered — classified, never a raw provider string. */
    failure: text(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    // ONE live batch per character — the §04 lock, as an index.
    uniqueIndex("creator_portrait_batch_live_uq")
      .on(table.lineageId)
      .where(sql`status = 'queued'`),
    index("creator_portrait_batch_lease_idx")
      .on(table.nextAttemptAt.asc().nullsLast())
      .where(sql`status = 'queued'`),
    index("creator_portrait_batch_user_idx").on(table.userId),
    // Deleting the character deletes its pending batches with it.
    foreignKey({
      columns: [table.lineageId],
      foreignColumns: [characterLineage.id],
      name: "creator_portrait_batch_lineage_fkey",
    }).onDelete("cascade"),
    check(
      "creator_portrait_batch_status",
      sql.raw(`status IN (${sqlList(CREATOR_PORTRAIT_BATCH_STATUSES)})`),
    ),
    check("creator_portrait_batch_requested", sql`requested > 0`),
    check("creator_portrait_batch_images_arr", sql`jsonb_typeof(image_ids) = 'array'::text`),
  ],
);
