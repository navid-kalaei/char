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
  boolean,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { characterLineage } from "./character";
import { sqlList } from "./check-lists";
import {
  CREATOR_BUILD_STATUSES,
  CREATOR_CHARGE_STATES,
  CREATOR_DEAL_STATUSES,
  CREATOR_PORTRAIT_BATCH_STATUSES,
  CREATOR_PORTRAIT_BATCH_WAITING,
  CREATOR_SUGGESTION_STATUSES,
  type CreatorBuildSections,
  type CreatorBuildStatus,
  type CreatorChargeState,
  type CreatorDealStatus,
  type CreatorPortraitBatchStatus,
  type CreatorPortraitBatchWaiting,
  type CreatorSuggestionStatus,
} from "../../lib/characters/creator-schema";

// The character creator's data layer (docs/architecture/data-storage.md §creator).
//
// One rule: the IDEA is the root of everything. Its dealt SUGGESTIONS become
// CAST MEMBERS when picked, and a member is the workflow identity of one
// character being written — the character itself (the lineage) is that member's
// private storage until the build turns ready ("birth": the one visibility
// predicate lives in creator-store.ts). The URL/API tree mirrors this ownership:
// /ideas/<ideaRef>/cast/<memberRef>.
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
    // Humane URL alias (short-id.ts): the [id] segment of
    // /api/ideas/[ideaRef]/suggestions/[id]/skip. The UUID PK stays the internal
    // key (creator_cast_member.suggestion_id points at it); resolution is
    // userId-scoped, so a foreign ref 404s exactly like an unknown one.
    shortId: text("short_id").notNull(),
    ideaId: text("idea_id").notNull(),
    // Denormalized from the idea: isolation scoping (fragility rule 6) and the
    // test-footprint wipe both key on user_id without a join. Same reason
    // studio_turn carries one.
    userId: text("user_id").notNull(),
    name: text().notNull(),
    /** The italic you↔character angle; later seeds the scenario field. */
    hook: text().notNull(),
    blurb: text().notNull(),
    /** "female" | "male" | "nonbinary", pinned at deal time from the idea's
     *  locked frame — what `identity.pronouns` inherits at blueprint time and
     *  what the portrait's subject anchor is built from (flaws audit §1.2).
     *  NULLABLE only because rows dealt before 0078 have neither this nor `age`;
     *  every new row has both (creatorSuggestionConceptSchema requires them). */
    gender: text(),
    /** Whole years, always ≥ 18 on a new row (the 18+ platform floor). */
    age: integer(),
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
    uniqueIndex("creator_suggestion_short_id_uq").on(table.shortId),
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
    /** RECORD ONLY: the per-card "est." quoted at enqueue, µUSD (dealCardQuote).
     *  Never read for billing — since 2026-09-17 (B13) every card is charged
     *  cost-plus at settle. Pre-B13 rows hold the old flat price they settled at. */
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
    /** "Create directly" (the cast page): every card this hand deals is picked
     *  and built the moment the hand lands, with no picking step. Frozen at
     *  enqueue like `cap`, because the enqueue gate already checked the wallet
     *  against the suggestions AND their builds. */
    autoBuild: boolean("auto_build").default(false).notNull(),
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
 * A CAST MEMBER: the creator's workflow row for ONE character being built from
 * an idea. It has its OWN identity (`id` + `short_id` — the [memberRef] every
 * cast URL and API path carries): the sheet belongs to the cast, not to the
 * character. The row exists from BUILD START, which is what makes an abandoned
 * build a resumable draft on the idea's cast page rather than a lost tab.
 *
 * `lineage_id` is the member's STORAGE ENGINE, not its identity: the card
 * snapshot chain, lorebook rows and portraits all live on the lineage from the
 * first write (character.ts), but the character is only BORN — visible in the
 * library, chattable, publishable — when this row flips draft→ready. The one
 * unborn/born predicate is `unbornLineageIds()` in creator-store.ts; the
 * lineage id itself never crosses the creator wire.
 *
 * `suggestion_id` is nullable and deliberately FK-less: null is the "build my
 * idea as written" escape hatch (wireframe 02), and like every other provenance
 * pointer in this codebase it records what happened rather than enforcing that
 * the referent still exists. `idea_id` IS an FK — a member with no idea has no
 * cast to live on.
 */
export const creatorCastMember = pgTable(
  "creator_cast_member",
  {
    id: text().primaryKey().notNull(),
    // Humane URL alias (short-id.ts) — the [memberRef] in
    // /ideas/<ideaRef>/cast/<memberRef> and the API tree.
    shortId: text("short_id").notNull(),
    userId: text("user_id").notNull(),
    ideaId: text("idea_id").notNull(),
    /** The character this member is writing INTO — storage, never identity. */
    lineageId: text("lineage_id").notNull(),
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
    /** The build's HOLD, frozen at enqueue (µUSD) — doc item C11: the ceiling
     *  the user was quoted is what the runner reserves AND caps the cost-plus
     *  settle at, so a constant change mid-queue can't move a queued build's
     *  ceiling. Re-frozen on a re-charging retry (economically a fresh build).
     *  NULL (legacy rows) = CREATOR_BUILD_HOLD_MICRO. Named `price_micro`
     *  from its flat-price days (2026-08-18 → 2026-09-23); the column is the
     *  same, its meaning is "up to". */
    priceMicro: integer("price_micro"),
    /** The one-line appearance ("look line") the description stage lands —
     *  editable while queued; every portrait batch reads it at render time. */
    look: text(),
    /** Image model + seed frozen at first render, so rerolls are faithful
     *  (same checkpoint; params.seed also lands on every generated_image row). */
    portraitModelId: text("portrait_model_id"),
    portraitSeed: integer("portrait_seed"),
    // The PINNED visual identity (images/visual-identity.ts VisualIdentity) —
    // lands ONCE from the blueprint; the Studio never writes it (a studio trait
    // change is a session override, studio_session.visual_override). NULL on
    // pre-visual builds (no backfill): those keep rendering from `look`.
    visual: jsonb(),
    // The canonical reference: the generated_image whose bytes are the CURRENT
    // avatar (set by applyImageAsAvatar). Studio turns img2img from it by
    // default. NO FK — same rationale as studio_turn.reference_image_id: a
    // deleted image simply fails to resolve and the turn falls back to txt2img.
    referenceImageId: text("reference_image_id"),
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
    /** First runner pass, stamped ONCE (COALESCE — `job_started` fires per pass,
     *  so a resumed build must keep its first start). `created_at → started_at`
     *  is the queue wait. NULL = never leased. */
    startedAt: bigint("started_at", { mode: "number" }),
    /** The draft→ready flip. `created_at → ready_at` is the build's wall clock —
     *  the ONE end-to-end latency number. NULL = never finished (still building,
     *  or abandoned). No backfill: pre-2026-09 rows stay NULL. */
    readyAt: bigint("ready_at", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    uniqueIndex("creator_cast_member_short_id_uq").on(table.shortId),
    // ONE member per character: the lineage is this member's private storage.
    uniqueIndex("creator_cast_member_lineage_uq").on(table.lineageId),
    // The cast: every member of one idea, oldest-first (the page fills in
    // build order).
    index("creator_cast_member_idea_idx").on(
      table.ideaId.asc().nullsLast(),
      table.createdAt.asc().nullsLast(),
    ),
    index("creator_cast_member_user_idx").on(table.userId),
    // The runner's lease scan: due builds, oldest wake first. Partial on the
    // wake column itself (not status — a ready build can still owe its
    // portrait), so idle rows never enter the index.
    index("creator_cast_member_lease_idx")
      .on(table.nextAttemptAt.asc().nullsLast())
      .where(sql`next_attempt_at IS NOT NULL`),
    foreignKey({
      columns: [table.ideaId],
      foreignColumns: [creatorIdea.id],
      name: "creator_cast_member_idea_fkey",
    }).onDelete("cascade"),
    // Deleting the character deletes its member row: the cast is a view of live
    // storage, so a deleted lineage must leave no ghost cell.
    foreignKey({
      columns: [table.lineageId],
      foreignColumns: [characterLineage.id],
      name: "creator_cast_member_lineage_fkey",
    }).onDelete("cascade"),
    check(
      "creator_cast_member_status",
      sql.raw(`status IN (${sqlList(CREATOR_BUILD_STATUSES)})`),
    ),
    check("creator_cast_member_sections_obj", sql`jsonb_typeof(sections) = 'object'::text`),
    check(
      "creator_cast_member_charge",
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
    /** The cast member whose look this batch renders. The render itself still
     *  roots in the member's lineage (generated_image is lineage-keyed, §10.2);
     *  the runner resolves member → lineage at render time. */
    memberId: text("member_id").notNull(),
    /** CreatorPortraitBatchStatus — queued (incl. rendering) | done | failed. */
    status: text().$type<CreatorPortraitBatchStatus>().notNull(),
    /** Frozen at enqueue (= PORTRAIT_BATCH_SIZE): the tap's advertised count,
     *  so a future size change can't retroactively widen a queued batch. */
    requested: integer().notNull(),
    /** string[] — generated_image ids delivered so far, append-only. */
    imageIds: jsonb("image_ids").$type<string[]>().default([]).notNull(),
    attempts: integer().default(0).notNull(),
    nextAttemptAt: bigint("next_attempt_at", { mode: "number" }),
    /** CreatorPortraitBatchWaiting — set when a pass PARKED behind a brake (the
     *  per-user image bucket or the global concurrency cap) instead of failing.
     *  `next_attempt_at` is then the honest "come back at" time rather than a
     *  lease expiry, which is what lets the strip say "waiting ~Ns" instead of
     *  pulsing as if it were rendering. Cleared by the lease that runs next. */
    waiting: text().$type<CreatorPortraitBatchWaiting>(),
    /** Why nothing rendered — classified, never a raw provider string. */
    failure: text(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    // ONE live batch per member — the §04 lock, as an index.
    uniqueIndex("creator_portrait_batch_live_uq")
      .on(table.memberId)
      .where(sql`status = 'queued'`),
    index("creator_portrait_batch_lease_idx")
      .on(table.nextAttemptAt.asc().nullsLast())
      .where(sql`status = 'queued'`),
    index("creator_portrait_batch_user_idx").on(table.userId),
    // Deleting the member (or its idea/lineage, which cascade into it) deletes
    // its pending batches with it.
    foreignKey({
      columns: [table.memberId],
      foreignColumns: [creatorCastMember.id],
      name: "creator_portrait_batch_member_fkey",
    }).onDelete("cascade"),
    check(
      "creator_portrait_batch_status",
      sql.raw(`status IN (${sqlList(CREATOR_PORTRAIT_BATCH_STATUSES)})`),
    ),
    check(
      "creator_portrait_batch_waiting",
      sql.raw(`waiting IS NULL OR waiting IN (${sqlList(CREATOR_PORTRAIT_BATCH_WAITING)})`),
    ),
    check("creator_portrait_batch_requested", sql`requested > 0`),
    check("creator_portrait_batch_images_arr", sql`jsonb_typeof(image_ids) = 'array'::text`),
  ],
);
