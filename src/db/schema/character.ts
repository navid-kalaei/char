import { pgTable, index, uniqueIndex, primaryKey, foreignKey, check, text, jsonb, bigint, integer, boolean, real, type AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { REMOVAL_KIND_LIST, STORED_VERDICT_LIST, sqlList } from "./check-lists";
import { UNLOCK_REVOKED_REASONS } from "@/lib/community/character-pricing";

// character-store.ts / character-archive.ts / character-trust.ts / published-catalog.ts

export const characterCard = pgTable(
  "character_card",
  {
    cardId: text("card_id").primaryKey().notNull(),
    card: jsonb().notNull(),
    avatarHash: text("avatar_hash"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    // What the card IS once its label is stripped: sha256 of the card in its
    // CANONICAL shape (parse → Character → buildCardJson, with `name` blanked)
    // plus the avatar hash — computed in TS by `cardBodyHash` (characters.ts),
    // never in SQL, because stored cards come in two shapes (an import keeps its
    // original V2/V3 object; every edit re-emits the canonical one) and a
    // rename of an imported card would otherwise change the "body". This is the
    // ONE "same character, any name" predicate the publish duplicate gate uses
    // (published-catalog.ts cardPublishedElsewhere). NULL only on rows written
    // before 0089 until the boot backfill (body-hash-backfill.ts) fills them.
    bodyHash: text("body_hash"),
  },
  (table) => [
    check("character_card_card_obj", sql`jsonb_typeof(card) = 'object'::text`),
    index("character_card_body_hash_idx").on(table.bodyHash),
  ],
);

// Per-snapshot ownership/entitlement. Identity (what the library lists, what a
// chat belongs to) is the LINEAGE (character_lineage); a pointer just records
// that this user is entitled to resolve this exact immutable cardId — so chats
// pinned to an older snapshot can still load it. Edit/revert/clone add a pointer
// for the new cardId and keep old ones. `tags_override` is superseded by
// character_lineage.tags_override (kept here only for backwards compatibility).
export const characterPointer = pgTable(
  "character_pointer",
  {
    userId: text("user_id").notNull(),
    cardId: text("card_id").notNull(),
    source: text().notNull(),
    tagsOverride: jsonb("tags_override").$type<string[]>(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
  },
  (table) => [
    // Cards are IMMUTABLE and SHARED (content-addressed, deduped across users),
    // so a reference to one must never be able to dangle. NO ACTION rather than
    // cascade: deleting a card out from under a live reference is the mistake,
    // not something to propagate. Nothing deletes cards today — the "later GC
    // sweep" the store's comment promises was never built — which is exactly
    // why the constraint is cheap now and load-bearing the day it is.
    foreignKey({
      columns: [table.cardId],
      foreignColumns: [characterCard.cardId],
      name: "character_pointer_card_fkey",
    }),
    index("character_pointer_user_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.addedAt.desc().nullsFirst(),
    ),
    primaryKey({ columns: [table.cardId, table.userId], name: "character_pointer_pkey" }),
    check(
      "character_pointer_tags_arr",
      sql`(tags_override IS NULL) OR (jsonb_typeof(tags_override) = 'array'::text)`,
    ),
  ],
);

// ── Lineage: the stable per-user identity of "this character" ────────────────
// A lineage survives edits: editing produces a new immutable cardId snapshot and
// MOVES the lineage's currentCardId (history row appended). `id` is a surrogate
// (never derived from a card — the store dedups, so cardId→lineageId is NOT a
// function). lineageId = identity; cardId = bytes. Owned by character-store.ts.
export const characterLineage = pgTable(
  "character_lineage",
  {
    id: text("id").primaryKey().notNull(),
    // Humane URL alias (short-id.ts): what /chat/[id] and /characters/[id] show
    // in the address bar. The UUID PK stays the internal key everywhere; UUID
    // URLs 308 to the short form. Globally unique, resolution is userId-scoped.
    shortId: text("short_id").notNull(),
    userId: text("user_id").notNull(),
    currentCardId: text("current_card_id").notNull(),
    source: text().notNull(),
    tagsOverride: jsonb("tags_override").$type<string[]>(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
    /**
     * Tombstone for `DELETE /api/characters/[id]?keep=chats` — the door that
     * removes the character but PROMISES to keep its conversations.
     *
     * The row has to survive for that promise to mean anything: a chat is
     * addressed `/chats/<characterRef>/<chatRef>` and the page resolves the
     * character segment, so hard-deleting the lineage left the kept chats
     * unopenable (and, once the list stopped rendering rows it couldn't
     * address, invisible). It is also what lets `chat.lineage_id` carry a real
     * foreign key: the only remaining hard delete is the one that takes the
     * chats with it.
     *
     * A tombstoned lineage is NOT a character. `listLineages` (and therefore
     * the library, the studio picker and every name map) excludes it, and
     * `resolveLineageRef` refuses it unless a caller explicitly opts in — the
     * chat pages are the only two that do.
     */
    deletedAt: bigint("deleted_at", { mode: "number" }),
    /**
     * Where the face sits in the avatar, as a 0–1 fraction from the top (CSS
     * `object-position` y). Crops that show a short band of tall card art (the
     * mobile chat art header) anchor on it. Null = `DEFAULT_AVATAR_FOCAL_Y`.
     * On the LINEAGE, not the card: moving the crop is not a new version, and
     * not on the avatar blob, which is hash-keyed and shared across users.
     */
    avatarFocalY: real("avatar_focal_y"),
    /**
     * Set when this lineage is a copy (clone, remix or fork) of a PAID
     * character: the `character_unlock` that entitled it. On the lineage, not
     * the card, because an edit moves `current_card_id` and no card match
     * survives one. Read by the publish core (a stamped lineage is never
     * republished — `paid_source`); it is also what a per-turn revocation
     * check would read. NULL = not derived from a paid character.
     */
    unlockId: text("unlock_id").references((): AnyPgColumn => characterUnlock.id),
  },
  (table) => [
    // The lineage's CURRENT snapshot. Same reasoning as the pointer above: a
    // character whose card vanished renders as nothing, so the reference is not
    // allowed to dangle.
    foreignKey({
      columns: [table.currentCardId],
      foreignColumns: [characterCard.cardId],
      name: "character_lineage_current_card_fkey",
    }),
    uniqueIndex("character_lineage_short_id_uq").on(table.shortId),
    index("character_lineage_user_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.addedAt.desc().nullsFirst(),
    ),
    // Slice 6b's §10.4 fan-out: "who holds an unedited clone of one of this
    // character's published versions" is a lookup BY CARD across all users —
    // the user-leading index above cannot serve it, and without this the
    // publish path seq-scans every lineage on the platform (EXPLAIN'd at 200k
    // rows: 11.7 ms → 0.03 ms, fragility rule 14).
    index("character_lineage_current_card_idx").on(table.currentCardId),
    check(
      "character_lineage_avatar_focal_y_range",
      sql`(avatar_focal_y IS NULL) OR (avatar_focal_y >= 0 AND avatar_focal_y <= 1)`,
    ),
    check(
      "character_lineage_tags_arr",
      sql`(tags_override IS NULL) OR (jsonb_typeof(tags_override) = 'array'::text)`,
    ),
  ],
);

// Append-only snapshot chain per lineage (the quiet "previous saves" history).
// PK is (lineageId, seq) — NOT (lineageId, cardId): revert re-points to an
// existing cardId and appends a NEW row, so the same cardId can recur.
export const characterLineageHistory = pgTable(
  "character_lineage_history",
  {
    lineageId: text("lineage_id").notNull(),
    cardId: text("card_id").notNull(),
    seq: integer().notNull(),
    at: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    // History belongs to its lineage: `deleteLineage` deletes these by hand, and
    // every path that did not go through it leaked them (161 orphans by the time
    // this landed). The cascade is the guarantee that hand-written delete was.
    foreignKey({
      columns: [table.lineageId],
      foreignColumns: [characterLineage.id],
      name: "character_lineage_history_lineage_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.cardId],
      foreignColumns: [characterCard.cardId],
      name: "character_lineage_history_card_fkey",
    }),
    index("character_lineage_history_lineage_idx").using(
      "btree",
      table.lineageId.asc().nullsLast(),
      table.seq.asc().nullsLast(),
    ),
    primaryKey({
      columns: [table.lineageId, table.seq],
      name: "character_lineage_history_pkey",
    }),
  ],
);

// Optional user-given name for a specific version (lineage + snapshot). Keyed by
// (lineageId, cardId) — NOT by history seq: a label names a VERSION (the bytes),
// and a cardId can recur across history rows (revert re-points to it), so the
// name must follow the snapshot, not the log row. Absent row = unnamed version.
export const characterCardLabel = pgTable(
  "character_card_label",
  {
    lineageId: text("lineage_id").notNull(),
    cardId: text("card_id").notNull(),
    label: text().notNull(),
    at: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.lineageId],
      foreignColumns: [characterLineage.id],
      name: "character_card_label_lineage_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.cardId],
      foreignColumns: [characterCard.cardId],
      name: "character_card_label_card_fkey",
    }),
    index("character_card_label_lineage_idx").using(
      "btree",
      table.lineageId.asc().nullsLast(),
    ),
    primaryKey({
      columns: [table.lineageId, table.cardId],
      name: "character_card_label_pkey",
    }),
  ],
);

// idSetStore-backed registries (character-archive.ts, character-trust.ts).
// NOTE: `item_id` now holds a LINEAGE id (not a cardId) — archive/trust are
// per-character (lineage) concerns that must survive edits. The physical column
// name is kept (no rename) to avoid drizzle-kit's interactive rename prompt.
export const characterArchive = pgTable(
  "character_archive",
  {
    userId: text("user_id").notNull(),
    itemId: text("item_id").notNull(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("character_archive_item_idx").using(
      "btree",
      table.itemId.asc().nullsLast(),
    ),
    primaryKey({ columns: [table.itemId, table.userId], name: "character_archive_pkey" }),
  ],
);

export const characterImported = pgTable(
  "character_imported",
  {
    userId: text("user_id").notNull(),
    itemId: text("item_id").notNull(),
    addedAt: bigint("added_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("character_imported_item_idx").using(
      "btree",
      table.itemId.asc().nullsLast(),
    ),
    primaryKey({ columns: [table.itemId, table.userId], name: "character_imported_pkey" }),
  ],
);

/**
 * Remix provenance (community slice 5b — architecture §3.1 "Remix", Epic H).
 *
 * ONE row per remixed lineage, stamped at remix time and NEVER updated: it pins
 * the source publication AND the exact version the copy was taken from, which is
 * what makes "the original's later edits never reach the remix" (H1) a property
 * of the data rather than a promise.
 *
 * Deliberately FK-less, like every other provenance row in the community layer:
 *   • the source publication may be tombstoned (§1.3 — chains keep their trail);
 *   • the remixer may delete their private character, and the row must outlive it
 *     so the published remix's badge and the family tree still resolve.
 * `lineage_id` is the PK because a lineage is remixed from exactly one place —
 * multiple remixes OF one character are separate lineages (H1: no dedup, unlike
 * the persona copy).
 */
export const characterRemix = pgTable(
  "character_remix",
  {
    /** The REMIXER's new lineage (their private, editable copy). */
    lineageId: text("lineage_id").primaryKey().notNull(),
    /** `published_character.public_id` of the original. */
    sourcePublicId: text("source_public_id").notNull(),
    /** The `published_character_version.seq` the copy was taken from. Version
     *  rows are append-only and never deleted, so this always resolves — even
     *  after the source is tombstoned. */
    sourceVersionSeq: integer("source_version_seq").notNull(),
    at: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    // The remixer's OWN lineage — a private row, so it goes when they delete the
    // character. `source_public_id` deliberately keeps no FK: provenance has to
    // outlive the original's removal.
    foreignKey({
      columns: [table.lineageId],
      foreignColumns: [characterLineage.id],
      name: "character_remix_lineage_fkey",
    }).onDelete("cascade"),
    // "Which published characters are remixes of THIS one" — the Remixes shelf,
    // the family walk, and the Discover badge batch all read by source.
    index("character_remix_source_idx").on(table.sourcePublicId),
  ],
);

// The Discover catalog — a self-contained table over content-addressed
// `character_card` rows, NOT a shadow user account (the pre-decoupling model that
// silently emptied Discover when its pinned `PUBLIC_LIBRARY_USER_ID` account was
// deleted). One row per published character:
//   • `public_id`  — stable Discover identity + clone target (the /start/[id] id).
//   • `card_id`    — the current published snapshot (Discover joins character_card).
//   • `source_*`   — the publishing admin (attribution + "Published ✓" badge). NO
//                    FK, matching the other character_* tables — so a catalog entry
//                    SURVIVES the admin's deletion (a user/account delete can never
//                    empty Discover again). That resilience is the whole point.
//   • `tags_override` — admin tag edits sync here so Discover reflects them without
//                    forking the content-addressed card.
//   • `archived_at` — unpublish sets it; Discover filters `archived_at IS NULL`. The
//                    row is KEPT so a later republish reuses the same `public_id`.
//
// Community slice 5a (architecture §3.1) turns this admin-only catalog into the
// USER-facing publish target as well, so it grows the columns every other
// `published_*` table already has:
//   • `removed_*`      — the §1.3 tombstone (author/moderation/account). Distinct
//                        from `archived_at`, which is the RETIRED admin-unpublish
//                        action: already-archived rows stay hidden forever, and
//                        `live = archived_at IS NULL AND removed_at IS NULL`.
//   • `featured_at`    — admin curation becomes the *Featured* editorial layer
//                        (decision 10); dormant until a surface sorts on it.
//   • `current_seq`    — the latest `published_character_version.seq`. Additive
//                        vs. §3.1 (rationale recorded there): the atomic
//                        `current_seq + 1` UPDATE is what makes concurrent
//                        republishes race-safe, exactly as on published_persona;
//                        MAX(seq) would race, and card_id can't stand in for it
//                        (a revert republishes bytes the character already had).
//   • counters         — `chat_started_count` (stamped by /start) and `view_count`
//                        (counting logic is slice 6 — reads 0 until then).
export const publishedCharacter = pgTable(
  "published_character",
  {
    publicId: text("public_id").primaryKey().notNull(),
    cardId: text("card_id").notNull(),
    sourceUserId: text("source_user_id").notNull(),
    sourceLineageId: text("source_lineage_id").notNull(),
    tagsOverride: jsonb("tags_override").$type<string[]>(),
    archivedAt: bigint("archived_at", { mode: "number" }),
    publishedAt: bigint("published_at", { mode: "number" }).notNull(),
    currentSeq: integer("current_seq").notNull().default(1),
    featuredAt: bigint("featured_at", { mode: "number" }),
    chatStartedCount: integer("chat_started_count").notNull().default(0),
    viewCount: integer("view_count").notNull().default(0),
    removedAt: bigint("removed_at", { mode: "number" }),
    removedKind: text("removed_kind"),
    // Studio slice 4: creator opt-in — "anyone may generate images of this
    // character" (via their own silent clone). Catalog-row metadata, not
    // content: it survives republish and is never part of a version row.
    allowImageGeneration: boolean("allow_image_generation").notNull().default(false),
    // The idea the character was built under, COPIED at publish time (2026-09-26:
    // publishing a character publishes its idea). A copy, not a join: the
    // publication outlives the publisher's account while creator_idea is erased
    // with it, and the idea is verbatim + permanent so the copy never drifts.
    // NULL = not built from an idea, or published before this column existed
    // (no backfill — those publishers were never told the sentence would go
    // public; the next republish copies it).
    originIdeaText: text("origin_idea_text"),
    // What Discover's search reads (server-side-search migration, Prompt 3):
    // `publishedSearchText(card, @handle)` — the card's `characterSearchFields`
    // plus the creator's handle, lower-cased once at WRITE time by the publish
    // core (and re-written on an admin tag edit / a handle claim). Lives on the
    // catalog row, not the version row: search is over the CURRENT version of
    // each live character, and the liveness predicate + `tags_override` are
    // here. The '' default only satisfies NOT NULL — the column shipped before
    // the platform had a publication, so no row is ever written without it.
    searchText: text("search_text").notNull().default(""),
    // Paid characters (lib/community/character-pricing.ts). Catalog metadata
    // like `featured_at`: sticky across republishes, never part of a version.
    // `price_micro` NULL = free. A sale applies while `sale_ends_at` is in the
    // future; an ENDED sale keeps both sale columns so the 30-day rule can read
    // when it ended. `priced_at` = when the LIST price last changed. Written
    // only by `setCharacterPrice` (character-unlocks.ts); read only through
    // `effectivePrice`.
    priceMicro: bigint("price_micro", { mode: "number" }),
    salePriceMicro: bigint("sale_price_micro", { mode: "number" }),
    saleEndsAt: bigint("sale_ends_at", { mode: "number" }),
    pricedAt: bigint("priced_at", { mode: "number" }),
  },
  (table) => [
    // One catalog entry per source lineage — republish UPDATES it, never duplicates.
    uniqueIndex("published_character_source_idx").on(
      table.sourceUserId,
      table.sourceLineageId,
    ),
    // The Discover scan reads only live rows; keep that partial index cheap.
    index("published_character_live_idx")
      .on(table.archivedAt)
      .where(sql`archived_at IS NULL`),
    // Slice 5b joins the catalog BY SOURCE LINEAGE — `character_remix` is keyed
    // by the remixer's lineage, so every provenance read (badge batch, remix
    // shelf, family walk) lands here. The unique index above starts with
    // `source_user_id`, so it cannot serve a lineage-only lookup: without this
    // one, each of those joins seq-scans the whole catalog (EXPLAIN'd at 200k
    // rows — 12 ms seq scan → 0.03 ms index scan, fragility rule 14).
    index("published_character_source_lineage_idx").on(table.sourceLineageId),
    // Discover search: `search_text ILIKE '%term%'` per term, served by a
    // trigram GIN (pg_trgm, installed by migration 0100). Partial on the live
    // predicate every search carries (`liveOnly()`), so tombstoned/archived
    // rows never cost index space. A term under 3 characters cannot use a
    // trigram index and falls back to a scan — of the LIVE set only, which is
    // what bounds it (`discover-search.ts` says so at the query).
    index("published_character_search_trgm")
      .using("gin", sql`${table.searchText} gin_trgm_ops`)
      .where(sql`archived_at IS NULL AND removed_at IS NULL`),
    check(
      "published_character_tags_arr",
      sql`(tags_override IS NULL) OR (jsonb_typeof(tags_override) = 'array'::text)`,
    ),
    check(
      "published_character_removed_kind",
      sql.raw(`removed_kind IS NULL OR removed_kind IN (${REMOVAL_KIND_LIST})`),
    ),
    // Tombstone fields travel together (same invariant as every other
    // published_* table) — a kind without a timestamp is a write-path bug.
    check("published_character_removed_pair", sql`(removed_at IS NULL) = (removed_kind IS NULL)`),
    check("published_character_price_positive", sql`(price_micro IS NULL) OR (price_micro > 0)`),
    // The sale columns travel together, and a sale is a real reduction of a
    // real list price.
    check("published_character_sale_pair", sql`(sale_price_micro IS NULL) = (sale_ends_at IS NULL)`),
    check(
      "published_character_sale_lower",
      sql`(sale_price_micro IS NULL) OR (price_micro IS NOT NULL AND sale_price_micro > 0 AND sale_price_micro < price_micro)`,
    ),
  ],
);

/**
 * Append-only version history for a published character (§3.1). Publishing a
 * version COPIES NOTHING — the bytes are the immutable `character_card` row it
 * pins, so a version is `(public_id, seq) → card_id`. Every version stays
 * chattable forever (decision 18); `published_character.card_id` mirrors the
 * newest version's.
 *
 * `screen_verdict` is nullable ONLY for the seq-1 rows backfilled from the
 * pre-5a admin catalog: those were human-curated, never machine-screened, and
 * NULL says that honestly rather than claiming an "allow" nobody produced
 * (§10.2 grandfathering). Every row written from here on carries a verdict.
 */
export const publishedCharacterVersion = pgTable(
  "published_character_version",
  {
    publicId: text("public_id").notNull(),
    seq: integer().notNull(),
    cardId: text("card_id").notNull(),
    screenVerdict: text("screen_verdict"),
    publishedAt: bigint("published_at", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.publicId, table.seq] }),
    foreignKey({
      columns: [table.publicId],
      foreignColumns: [publishedCharacter.publicId],
      name: "published_character_version_public_id_fkey",
    }),
    // The widened B1 chat-publish gate + the public-avatar gate both ask "is
    // this card ANY published version?" — a card_id lookup, not a public_id one.
    // Without this index that question seq-scans the whole version table.
    index("published_character_version_card_idx").on(table.cardId),
    check(
      "published_character_version_verdict",
      sql.raw(`screen_verdict IS NULL OR screen_verdict IN (${STORED_VERDICT_LIST})`),
    ),
  ],
);

/**
 * One row per (buyer, paid character) purchase — the entitlement an unlock
 * debit bought. The money is in `wallet_ledger` (source 'character_unlock',
 * ref_id = this row's id); the credit that reverses it carries the same ref_id
 * under source 'character_unlock_refund'. Owned by character-unlocks.ts.
 *
 * `price_micro` is what was PAID (the sale price during a sale);
 * `list_price_micro` the list price at that moment. `seller_user_id` copies
 * `published_character.source_user_id` at the sale: a money row must say who
 * sold it without a join to a publication that can be tombstoned later.
 *
 * A re-purchase after a refund is a NEW row — history is kept, and the partial
 * unique index allows one LIVE unlock per (user, character).
 */
export const characterUnlock = pgTable(
  "character_unlock",
  {
    id: text("id").primaryKey().notNull(),
    userId: text("user_id").notNull(),
    publicId: text("public_id").notNull(),
    sellerUserId: text("seller_user_id").notNull(),
    priceMicro: bigint("price_micro", { mode: "number" }).notNull(),
    listPriceMicro: bigint("list_price_micro", { mode: "number" }).notNull(),
    /** The version current at purchase — a record only; an unlock covers every version. */
    versionSeq: integer("version_seq").notNull(),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    revokedAt: bigint("revoked_at", { mode: "number" }),
    revokedReason: text("revoked_reason", { enum: UNLOCK_REVOKED_REASONS }),
  },
  (table) => [
    foreignKey({
      columns: [table.publicId],
      foreignColumns: [publishedCharacter.publicId],
      name: "character_unlock_public_id_fkey",
    }),
    // THE access predicate's lookup, and "what has this user unlocked".
    uniqueIndex("character_unlock_live_uq")
      .on(table.userId, table.publicId)
      .where(sql`revoked_at IS NULL`),
    // Per-character sales ("N unlocked").
    index("character_unlock_public_idx").on(table.publicId),
    // The overdraft reversal walks one user's unlocks newest-first.
    index("character_unlock_user_idx").on(table.userId, table.createdAt.desc()),
    check("character_unlock_price_positive", sql`price_micro > 0 AND list_price_micro >= price_micro`),
    check(
      "character_unlock_revoked_reason_chk",
      sql.raw(`revoked_reason IS NULL OR revoked_reason IN (${sqlList(UNLOCK_REVOKED_REASONS)})`),
    ),
    check("character_unlock_revoked_pair", sql`(revoked_at IS NULL) = (revoked_reason IS NULL)`),
  ],
);

/**
 * Append-only audit of every price or sale change: who set what, when. Each
 * row holds the NEW values (the previous row is the "before"), like
 * `promo_audit`. A price cannot be reconstructed after the fact, and a price
 * dispute needs to know what a character cost on a given day.
 */
export const characterPriceChange = pgTable(
  "character_price_change",
  {
    id: text("id").primaryKey().notNull(),
    publicId: text("public_id").notNull(),
    actorUserId: text("actor_user_id").notNull(),
    priceMicro: bigint("price_micro", { mode: "number" }),
    salePriceMicro: bigint("sale_price_micro", { mode: "number" }),
    saleEndsAt: bigint("sale_ends_at", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.publicId],
      foreignColumns: [publishedCharacter.publicId],
      name: "character_price_change_public_id_fkey",
    }),
    index("character_price_change_public_idx").on(table.publicId, table.createdAt.desc()),
  ],
);
