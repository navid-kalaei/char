import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
// Relative-safe alias: this module is also loaded by the strip-only script loader
// (scripts/ts-register.mjs), which honours the "@/" alias but not a bare dir import.
import {
  characterCard,
  characterLineage,
  db,
  publishedCharacter,
  publishedCharacterVersion,
} from "@/db/index";
import type { ImageScreenVerdict, RemovalKind } from "@/lib/community/types";
import { characterUrl } from "@/lib/community/urls";
import { nowMs } from "@/lib/now";

/**
 * The Discover catalog data layer — the single source of truth for what is public.
 *
 * This replaces the old "public-library pseudo-user" model (a shadow `user`
 * account that OWNED the published lineages, pinned by `PUBLIC_LIBRARY_USER_ID`).
 * That account could be deleted by a reseed/account-cleanup, silently emptying
 * Discover. The catalog is a self-contained table over content-addressed
 * `character_card` rows: one `published_character` row per published character,
 * with NO dependency on any user account existing. See `docs/features/publish-to-discover.md`.
 *
 * Every write is a single-row upsert/update keyed by the `(source_user_id,
 * source_lineage_id)` unique index, so concurrent publish/unpublish/tag-edits on
 * different characters never clobber each other (no whole-catalog read-modify-write).
 */

// A random public identity for a Discover entry (the /start/[id] + clone target).
const uuid = (): string => (globalThis as { crypto: Crypto }).crypto.randomUUID();

// Ids are used in URLs and DB predicates; keep the same path-traversal guard the
// old map used so a hostile id can never escape its column.
function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}
function assertIds(...ids: string[]): void {
  if (!ids.every(isSafeId)) throw new Error("Invalid id");
}

// DB-readback boundary (fragility rule 4): `tags_override` is jsonb we don't fully
// control — validate it as `string[]` instead of trusting the column type.
const tagsSchema = z.array(z.string());
function parseTags(raw: unknown): string[] | null {
  if (raw == null) return null;
  const r = tagsSchema.safeParse(raw);
  return r.success ? r.data : null;
}
/** The `tags_override` readback for a caller that selects the raw column
 *  itself (the search-text rewrite). Same boundary, one parser. */
export const parseCatalogTags = parseTags;

/**
 * "Live" = visible anywhere public. TWO independent ways a row stops being live,
 * and every read must honour both (§3.1):
 *   • `archived_at` — the RETIRED admin-unpublish action. Rows archived before it
 *     was retired stay hidden forever.
 *   • `removed_at`  — the §5 tombstone (author / moderation / account). The row
 *     survives so `/c/[id]` can render a stub and chains keep their trail; it is
 *     simply gone from every LIST.
 * One helper, imported by every query here — and EXPORTED (slice 7a) for the
 * other modules that join the catalog (forks, remixes, removal cascades) — so a
 * new read can't quietly ship with only half the predicate.
 */
export const liveOnly = () =>
  and(isNull(publishedCharacter.archivedAt), isNull(publishedCharacter.removedAt));

/** One live catalog entry, as Discover / clone consume it. */
export interface CatalogEntry {
  publicId: string;
  cardId: string;
  sourceUserId: string;
  sourceLineageId: string;
  tagsOverride: string[] | null;
  publishedAt: number;
  /** Admin curation — the *Featured* editorial layer (decision 10). Non-null =
   *  a staff pick. Replaced the card-level `favorite` flag as Discover's
   *  curation signal: `favorite` is import data with no way to toggle it. */
  featuredAt: number | null;
  /** Denormalized "N chats" counter — the "Most chats" Discover sort. Lives on
   *  the catalog row (not usage_event), so it is version-stable for free. */
  chatStartedCount: number;
  /** Studio slice 4: creator opt-in — anyone may generate images of this
   *  character (via their own silent clone). Catalog metadata, survives
   *  republish; gates DISCOVERY in the studio browse surfaces, not cloning. */
  allowImageGeneration: boolean;
  /** Paid characters (community/character-pricing.ts): NULL price = free.
   *  Never read these directly for "what does it cost" — `effectivePrice`. */
  priceMicro: number | null;
  salePriceMicro: number | null;
  saleEndsAt: number | null;
}

function toEntry(row: {
  publicId: string;
  cardId: string;
  sourceUserId: string;
  sourceLineageId: string;
  tagsOverride: unknown;
  publishedAt: number;
  featuredAt: number | null;
  chatStartedCount: number;
  allowImageGeneration: boolean;
  priceMicro: number | null;
  salePriceMicro: number | null;
  saleEndsAt: number | null;
}): CatalogEntry {
  return {
    publicId: row.publicId,
    cardId: row.cardId,
    sourceUserId: row.sourceUserId,
    sourceLineageId: row.sourceLineageId,
    tagsOverride: parseTags(row.tagsOverride),
    publishedAt: row.publishedAt,
    featuredAt: row.featuredAt,
    chatStartedCount: row.chatStartedCount,
    allowImageGeneration: row.allowImageGeneration,
    priceMicro: row.priceMicro,
    salePriceMicro: row.salePriceMicro,
    saleEndsAt: row.saleEndsAt,
  };
}

/** Every LIVE catalog entry (unpublished/archived rows excluded). The Discover
 *  catalog scan — account-independent, identical for every visitor. */
export async function listCatalog(): Promise<CatalogEntry[]> {
  const rows = await db.select().from(publishedCharacter).where(liveOnly());
  return rows.map(toEntry);
}

/** The LIVE entries for these public ids, in no particular order — one page
 *  of a search (`discover-search.ts`), which sorted and paged the ids in SQL
 *  and now needs the rows to build cards from. An id that is not live is
 *  simply absent. */
export async function listCatalogByIds(publicIds: readonly string[]): Promise<CatalogEntry[]> {
  const ids = [...new Set(publicIds)].filter(isSafeId);
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(publishedCharacter)
    .where(and(inArray(publishedCharacter.publicId, ids), liveOnly()));
  return rows.map(toEntry);
}

/** A single live entry by its public id (the clone / `/start/[id]` target), or
 *  null when unknown or unpublished. */
export async function getCatalogEntry(publicId: string): Promise<CatalogEntry | null> {
  if (!isSafeId(publicId)) return null;
  const rows = await db
    .select()
    .from(publishedCharacter)
    .where(and(eq(publishedCharacter.publicId, publicId), liveOnly()))
    .limit(1);
  return rows[0] ? toEntry(rows[0]) : null;
}

/**
 * **The one B1 predicate** (§3.1 / architecture §3.2 "Publish gate"): is this
 * content-addressed card ANY published version of a live character?
 *
 * It was `published_character.card_id = $1` — the CURRENT snapshot only —
 * everywhere, which was survivable while characters had no versions. Slice 5a
 * makes that card advance on every republish, so equality would turn a rare
 * failure into a routine one: a fork pins the card its STORY was written against
 * (decision 4), and any chat one version behind pins an older card too. Both
 * would become unpublishable with a misleading "this character isn't public",
 * and their avatars would 404 — while decision 18 says every published version
 * is publicly chattable, which is the honest reading of the gate.
 *
 * Returns the catalog public id (the caller pins it), or null. Every call site —
 * the chat-publish gate, its UX twin, and the public-avatar gate — goes through
 * HERE; the three used to spell the WHERE separately (fragility rule 3).
 */
export async function publishedCharacterForCard(
  cardId: string,
): Promise<{ publicId: string; allowImageGeneration: boolean } | null> {
  if (!isSafeId(cardId)) return null;
  const rows = await db
    .select({
      publicId: publishedCharacter.publicId,
      allowImageGeneration: publishedCharacter.allowImageGeneration,
    })
    .from(publishedCharacterVersion)
    .innerJoin(
      publishedCharacter,
      eq(publishedCharacter.publicId, publishedCharacterVersion.publicId),
    )
    .where(and(eq(publishedCharacterVersion.cardId, cardId), liveOnly()))
    // Deterministic when one card is a version of two characters (a remix that
    // never diverged, a revert): oldest publication wins, as the pre-5a gate did.
    .orderBy(publishedCharacter.publishedAt)
    .limit(1);
  return rows[0] ?? null;
}

/** Whether a content-addressed card is publicly reachable — the public-avatar
 *  gate. Any published VERSION counts: the version timeline renders old avatars
 *  and old versions stay chattable, so gating on the current card would break
 *  both. */
export async function isCardPublished(cardId: string): Promise<boolean> {
  return (await publishedCharacterForCard(cardId)) !== null;
}

/** allow|flag — what a version row may store (`refuse` blocks the publish, so it
 *  never reaches a row); NULL only on the grandfathered seq-1 backfill. */
export type StoredScreenVerdict = Exclude<ImageScreenVerdict, "refuse">;

export interface UpsertPublishedResult {
  /** The stable catalog id — minted on first publish, never changed after. */
  publicId: string;
  /** The version this publish IS (unchanged when nothing was appended). */
  seq: number;
  /** False when the card was already the published snapshot — republishing
   *  identical bytes is a no-op, not a phantom v2 in the timeline. */
  appended: boolean;
}

/** The publication already exists but can never be republished (§1.3). */
export class PublicationRemovedError extends Error {
  constructor() {
    super("This character's public page was removed and can't be republished.");
    this.name = "PublicationRemovedError";
  }
}

/**
 * Publish (or republish) a source lineage's snapshot, appending a version row.
 * Idempotent per `(sourceUserId, sourceLineageId)`: a first publish mints a new
 * `public_id` at seq 1; a republish UPDATES the same row's `card_id`, un-archives
 * it, and APPENDS the next version (so the Discover id + existing /start links +
 * clones stay stable while the timeline grows).
 *
 * Three behaviours worth knowing:
 *   • **Same bytes = no version.** Republishing the card that is already current
 *     returns `appended: false` and touches nothing — the timeline must not fill
 *     with identical entries because someone tapped Update twice.
 *   • **A tombstoned publication throws** `PublicationRemovedError`. Removal is
 *     forever: moderation removals must not be republish-around-able, and an
 *     author tombstone is the permanence they agreed to.
 *   • **The whole thing is one transaction**, and the parent UPDATE's row lock is
 *     what serializes concurrent republishes — the same `current_seq + 1` pattern
 *     personas use, so seq can never double-assign.
 */
export async function upsertPublished(args: {
  sourceUserId: string;
  sourceLineageId: string;
  cardId: string;
  tagsOverride?: string[] | null;
  publicId?: string; // caller-supplied id (backfill preserves old library-lineage ids)
  publishedAt?: number; // caller-supplied timestamp (backfill preserves the original)
  /** §10.1 trail. Omitted only by callers that legitimately never screened. */
  screenVerdict?: StoredScreenVerdict | null;
  /** Sticky (slice 4): `undefined` = keep the row's current value — so the
   *  admin door and backfills, which pass nothing, never reset a creator's
   *  opt-in. Only an explicit boolean writes the column. */
  allowImageGeneration?: boolean;
  /** The origin idea's sentence, copied onto the publication (2026-09-26:
   *  publishing a character publishes its idea). `undefined` = leave the
   *  column alone (backfills); `null` = the character has no idea. Written on
   *  EVERY publish call, unchanged-card ones included, so a pre-column
   *  publication picks it up the first time its owner taps Publish again. */
  originIdeaText?: string | null;
  /** The Discover search haystack for this snapshot (`publishedSearchText`,
   *  discover/search-text.ts). Written on EVERY call, unchanged-card ones
   *  included: the tags sync below changes the haystack too, and a pre-0101
   *  row picks its text up the first time its owner taps Publish again.
   *  `undefined` leaves the column alone. */
  searchText?: string;
  /** A NEW publication's birth price (µUSD) — so a paid character is never
   *  public and free for even one read. Used ONLY by the insert branch: every
   *  later price or sale change goes through `setCharacterPrice`
   *  (community/character-unlocks.ts), the one price writer. */
  initialPriceMicro?: number;
}): Promise<UpsertPublishedResult> {
  const { sourceUserId, sourceLineageId, cardId } = args;
  assertIds(sourceUserId, sourceLineageId, cardId);
  const newId = args.publicId ?? uuid();
  if (!isSafeId(newId)) throw new Error("Invalid public id");
  const now = args.publishedAt ?? nowMs();
  const verdict = args.screenVerdict ?? null;
  const tagsOverride = args.tagsOverride ?? null;
  // Spread into every branch's .set()/values(): {} when undefined = untouched.
  const allowGen =
    args.allowImageGeneration === undefined
      ? {}
      : { allowImageGeneration: args.allowImageGeneration };
  const origin = args.originIdeaText === undefined ? {} : { originIdeaText: args.originIdeaText };
  const search = args.searchText === undefined ? {} : { searchText: args.searchText };

  return db.transaction(async (tx) => {
    const existing = await tx
      .select({
        publicId: publishedCharacter.publicId,
        cardId: publishedCharacter.cardId,
        currentSeq: publishedCharacter.currentSeq,
        archivedAt: publishedCharacter.archivedAt,
        removedAt: publishedCharacter.removedAt,
      })
      .from(publishedCharacter)
      .where(
        and(
          eq(publishedCharacter.sourceUserId, sourceUserId),
          eq(publishedCharacter.sourceLineageId, sourceLineageId),
        ),
      )
      .limit(1);

    const row = existing[0];
    if (!row) {
      await tx.insert(publishedCharacter).values({
        publicId: newId,
        cardId,
        sourceUserId,
        sourceLineageId,
        tagsOverride,
        currentSeq: 1,
        archivedAt: null,
        publishedAt: now,
        ...allowGen,
        ...origin,
        ...search,
        ...(args.initialPriceMicro === undefined
          ? {}
          : { priceMicro: args.initialPriceMicro, pricedAt: now }),
      });
      await tx.insert(publishedCharacterVersion).values({
        publicId: newId,
        seq: 1,
        cardId,
        screenVerdict: verdict,
        publishedAt: now,
      });
      return { publicId: newId, seq: 1, appended: true };
    }

    if (row.removedAt !== null) throw new PublicationRemovedError();

    // Same snapshot → no new version. Two cases collapse here on purpose:
    //   • already live: nothing to publish (the timeline must not fill with
    //     identical entries because someone tapped Update twice);
    //   • archived: un-archiving restores a publication, it does not create a
    //     version — the bytes the public saw before are the bytes they see now.
    // Tags still sync either way; that is the admin tag path's whole job and was
    // never version-worthy.
    if (row.cardId === cardId) {
      await tx
        .update(publishedCharacter)
        .set({ tagsOverride, archivedAt: null, ...allowGen, ...origin, ...search })
        .where(eq(publishedCharacter.publicId, row.publicId));
      return { publicId: row.publicId, seq: row.currentSeq, appended: false };
    }

    const bumped = await tx
      .update(publishedCharacter)
      .set({
        cardId,
        tagsOverride,
        archivedAt: null,
        publishedAt: now,
        currentSeq: sql`${publishedCharacter.currentSeq} + 1`,
        ...allowGen,
        ...origin,
        ...search,
      })
      .where(and(eq(publishedCharacter.publicId, row.publicId), isNull(publishedCharacter.removedAt)))
      .returning({ seq: publishedCharacter.currentSeq });
    const seq = bumped[0]?.seq;
    if (seq === undefined) throw new PublicationRemovedError(); // tombstoned mid-flight
    await tx.insert(publishedCharacterVersion).values({
      publicId: row.publicId,
      seq,
      cardId,
      screenVerdict: verdict,
      publishedAt: now,
    });
    return { publicId: row.publicId, seq, appended: true };
  });
}

// ── Version history (§3.1) ───────────────────────────────────────────────────

export interface CharacterVersionMeta {
  seq: number;
  cardId: string;
  publishedAt: number;
}

/** The timeline, newest first. Every entry is chattable (decision 18). */
export async function listCharacterVersions(publicId: string): Promise<CharacterVersionMeta[]> {
  if (!isSafeId(publicId)) return [];
  return db
    .select({
      seq: publishedCharacterVersion.seq,
      cardId: publishedCharacterVersion.cardId,
      publishedAt: publishedCharacterVersion.publishedAt,
    })
    .from(publishedCharacterVersion)
    .where(eq(publishedCharacterVersion.publicId, publicId))
    .orderBy(desc(publishedCharacterVersion.seq));
}

/** The card a specific published version pins — the `/start/[id]?v=N` target.
 *  Live characters only BY DEFAULT: an old version of a tombstoned character is
 *  as gone as the character.
 *
 *  `includeRemoved` opts out, for the one case that legitimately needs the bytes
 *  of a dead publication: remix provenance (§3.1/H4). A remix's lineage row pins
 *  `(public_id, seq)` forever, and its badge and lineage chain must keep naming
 *  the original after the original is tombstoned — §1.3's whole point. It is a
 *  READ of a frozen name/avatar, never a path back into chatting it. */
export async function getVersionCardId(
  publicId: string,
  seq: number,
  opts: { includeRemoved?: boolean } = {},
): Promise<string | null> {
  if (!isSafeId(publicId) || !Number.isInteger(seq) || seq < 1) return null;
  const rows = await db
    .select({ cardId: publishedCharacterVersion.cardId })
    .from(publishedCharacterVersion)
    .innerJoin(
      publishedCharacter,
      eq(publishedCharacter.publicId, publishedCharacterVersion.publicId),
    )
    .where(
      and(
        eq(publishedCharacterVersion.publicId, publicId),
        eq(publishedCharacterVersion.seq, seq),
        ...(opts.includeRemoved ? [] : [liveOnly()]),
      ),
    )
    .limit(1);
  return rows[0]?.cardId ?? null;
}

// ── The publication row itself (tombstones, stats, owner state) ──────────────

export interface PublishedCharacterRow {
  publicId: string;
  cardId: string;
  sourceUserId: string;
  sourceLineageId: string;
  tagsOverride: string[] | null;
  currentSeq: number;
  featuredAt: number | null;
  chatStartedCount: number;
  viewCount: number;
  publishedAt: number;
  /** Non-null = the page renders a stub instead of the character. `archived_at`
   *  folds in here as a 404, not a stub: an admin unpublish predates the
   *  tombstone contract and was never announced to anyone. */
  removedKind: RemovalKind | null;
  archived: boolean;
  /** The idea the character was built under, copied at publish time — public
   *  content like the card (2026-09-26). Null: not built from an idea, or
   *  published before the column existed. */
  originIdeaText: string | null;
  /** Paid characters — see `CatalogEntry`. */
  priceMicro: number | null;
  salePriceMicro: number | null;
  saleEndsAt: number | null;
}

/** The price columns of one LIVE publication — the admin's "Price & sale"
 *  dialog. `pricedAt` is here and not on `CatalogEntry` because only the
 *  30-day sale rule reads it. */
export async function getCatalogPriceRow(publicId: string): Promise<{
  priceMicro: number | null;
  salePriceMicro: number | null;
  saleEndsAt: number | null;
  pricedAt: number | null;
} | null> {
  if (!isSafeId(publicId)) return null;
  const rows = await db
    .select({
      priceMicro: publishedCharacter.priceMicro,
      salePriceMicro: publishedCharacter.salePriceMicro,
      saleEndsAt: publishedCharacter.saleEndsAt,
      pricedAt: publishedCharacter.pricedAt,
    })
    .from(publishedCharacter)
    .where(and(eq(publishedCharacter.publicId, publicId), liveOnly()))
    .limit(1);
  return rows[0] ?? null;
}

/** By public id, INCLUDING tombstoned rows (the page renders their stub). */
export async function getPublishedCharacterRow(
  publicId: string,
): Promise<PublishedCharacterRow | null> {
  if (!isSafeId(publicId)) return null;
  const rows = await db
    .select()
    .from(publishedCharacter)
    .where(eq(publishedCharacter.publicId, publicId))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return {
    publicId: r.publicId,
    cardId: r.cardId,
    sourceUserId: r.sourceUserId,
    sourceLineageId: r.sourceLineageId,
    tagsOverride: parseTags(r.tagsOverride),
    currentSeq: r.currentSeq,
    featuredAt: r.featuredAt,
    chatStartedCount: r.chatStartedCount,
    viewCount: r.viewCount,
    publishedAt: r.publishedAt,
    // The CHECK pins the column to the union; narrow, don't cast wide.
    removedKind: (r.removedKind as RemovalKind | null) ?? null,
    archived: r.archivedAt !== null,
    originIdeaText: r.originIdeaText,
    priceMicro: r.priceMicro,
    salePriceMicro: r.salePriceMicro,
    saleEndsAt: r.saleEndsAt,
  };
}

/** The owner's publish state for one lineage — drives the ⋯ menu (null = never
 *  published). Scoped by `sourceUserId`, so another account's lineage id
 *  resolves to nothing. */
export async function publishedStateForLineage(
  sourceUserId: string,
  sourceLineageId: string,
): Promise<{
  publicId: string;
  currentSeq: number;
  cardId: string;
  removed: boolean;
  /** Admin-unpublished. Distinct from `removed`: an archived publication CAN be
   *  restored (republishing un-archives it), a removed one never can. A caller
   *  that treats "same card_id" as "nothing to do" must check this, or a
   *  republish-to-restore silently no-ops. */
  archived: boolean;
  /** Current opt-in state — what the publish core compares a requested flip
   *  against (the flag is sticky: an absent request never changes it). */
  allowImageGeneration: boolean;
  /** Current LIST price (null = free) — what a requested price is compared to. */
  priceMicro: number | null;
} | null> {
  if (!isSafeId(sourceUserId) || !isSafeId(sourceLineageId)) return null;
  const rows = await db
    .select({
      publicId: publishedCharacter.publicId,
      currentSeq: publishedCharacter.currentSeq,
      cardId: publishedCharacter.cardId,
      removedAt: publishedCharacter.removedAt,
      archivedAt: publishedCharacter.archivedAt,
      allowImageGeneration: publishedCharacter.allowImageGeneration,
      priceMicro: publishedCharacter.priceMicro,
    })
    .from(publishedCharacter)
    .where(
      and(
        eq(publishedCharacter.sourceUserId, sourceUserId),
        eq(publishedCharacter.sourceLineageId, sourceLineageId),
      ),
    )
    .limit(1);
  const r = rows[0];
  return r
    ? {
        publicId: r.publicId,
        currentSeq: r.currentSeq,
        cardId: r.cardId,
        removed: r.removedAt !== null,
        archived: r.archivedAt !== null,
        allowImageGeneration: r.allowImageGeneration,
        priceMicro: r.priceMicro,
      }
    : null;
}

/** The flag-only flip (slice 4): flipping the opt-in on an unchanged
 *  publication must not mint a version or re-screen — it's catalog metadata.
 *  Scoped by owner; a tombstoned publication stays frozen (archived is fine —
 *  restoring it later restores the choice made here). */
export async function setAllowImageGeneration(
  sourceUserId: string,
  sourceLineageId: string,
  value: boolean,
): Promise<void> {
  assertIds(sourceUserId, sourceLineageId);
  await db
    .update(publishedCharacter)
    .set({ allowImageGeneration: value })
    .where(
      and(
        eq(publishedCharacter.sourceUserId, sourceUserId),
        eq(publishedCharacter.sourceLineageId, sourceLineageId),
        isNull(publishedCharacter.removedAt),
      ),
    );
}

/**
 * Card art for a SHELF that spans many characters — the persona page's published
 * chats (persona hi-fi §02 draws every card with its character's art). One query
 * for the whole shelf, and it goes through `liveOnly()` like every other catalog
 * read: an archived or removed character simply drops its art, exactly as the
 * story page's single-row lookup already does. Absent from the map = render the
 * frozen name alone, never a 404ing <img>.
 */
export async function liveCardIdsFor(publicIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(publicIds)].filter(isSafeId);
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ publicId: publishedCharacter.publicId, cardId: publishedCharacter.cardId })
    .from(publishedCharacter)
    .where(and(inArray(publishedCharacter.publicId, ids), liveOnly()));
  return new Map(rows.map((r) => [r.publicId, r.cardId]));
}

/** The owner's LIVE publications keyed by source lineage id — drives the library
 *  ⋯ menu's Publish / Publish update split and its "View public page" link. */
export async function livePublishedByLineage(
  sourceUserId: string,
): Promise<
  Map<
    string,
    {
      publicId: string;
      currentSeq: number;
      url: string;
      featured: boolean;
      allowImageGeneration: boolean;
      /** Current LIST price; null = free. */
      priceMicro: number | null;
    }
  >
> {
  if (!isSafeId(sourceUserId)) return new Map();
  const rows = await db
    .select({
      sourceLineageId: publishedCharacter.sourceLineageId,
      publicId: publishedCharacter.publicId,
      currentSeq: publishedCharacter.currentSeq,
      featuredAt: publishedCharacter.featuredAt,
      allowImageGeneration: publishedCharacter.allowImageGeneration,
      priceMicro: publishedCharacter.priceMicro,
    })
    .from(publishedCharacter)
    .where(and(eq(publishedCharacter.sourceUserId, sourceUserId), liveOnly()));
  // No name is in scope here (this reads catalog rows, not cards), so the URL is
  // the bare-id canonical form the builder emits when it has nothing to slugify
  // — /c/[id] resolves by id and 308s to the slugged form. It still goes through
  // `characterUrl` (§7.1: no hand-built community path, anywhere).
  return new Map(
    rows.map((r) => [
      r.sourceLineageId,
      {
        publicId: r.publicId,
        currentSeq: r.currentSeq,
        url: characterUrl(r.publicId),
        featured: r.featuredAt !== null,
        allowImageGeneration: r.allowImageGeneration,
        priceMicro: r.priceMicro,
      },
    ]),
  );
}

/** Is this CHARACTER — its content + portrait, whatever it is named — already
 *  live under a DIFFERENT publication? The "you saved this from Discover and
 *  never changed it" refusal (owner call 2026-07-27), widened 2026-09-15 to the
 *  card's `body_hash` (name stripped): matching the exact card_id let a remix go
 *  public as a byte-identical copy under a new name, since a rename mints a new
 *  card_id. Any version row counts, so a chain that reverts to a grandparent's
 *  content is caught too. The path to a second public copy is a remix that has
 *  actually diverged (slice 5b), never a same-content second catalog entry. */
export async function cardPublishedElsewhere(
  cardId: string,
  sourceUserId: string,
  sourceLineageId: string,
): Promise<{ publicId: string } | null> {
  if (!isSafeId(cardId)) return null;
  const rows = await db
    .select({ publicId: publishedCharacter.publicId })
    .from(publishedCharacterVersion)
    .innerJoin(
      publishedCharacter,
      eq(publishedCharacter.publicId, publishedCharacterVersion.publicId),
    )
    .innerJoin(characterCard, eq(characterCard.cardId, publishedCharacterVersion.cardId))
    .where(
      and(
        // The candidate's own body, resolved in the same statement (PK lookup).
        // The exact card stays a floor: it is the same character by definition,
        // and a pre-backfill row (body_hash NULL) must still refuse a clone.
        sql`(${characterCard.cardId} = ${cardId} OR ${characterCard.bodyHash} = (SELECT body_hash FROM character_card WHERE card_id = ${cardId}))`,
        liveOnly(),
        // "Elsewhere" = not this user's own publication of this lineage, which is
        // the ordinary republish path and must never trip this.
        sql`NOT (${publishedCharacter.sourceUserId} = ${sourceUserId} AND ${publishedCharacter.sourceLineageId} = ${sourceLineageId})`,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** §1.3 tombstone by source lineage (the private character was deleted). */
export async function tombstonePublishedCharacter(
  sourceUserId: string,
  sourceLineageId: string,
  kind: RemovalKind,
): Promise<string | null> {
  if (!isSafeId(sourceUserId) || !isSafeId(sourceLineageId)) return null;
  const rows = await db
    .update(publishedCharacter)
    .set({ removedAt: nowMs(), removedKind: kind })
    .where(
      and(
        eq(publishedCharacter.sourceUserId, sourceUserId),
        eq(publishedCharacter.sourceLineageId, sourceLineageId),
        isNull(publishedCharacter.removedAt),
      ),
    )
    .returning({ publicId: publishedCharacter.publicId });
  return rows[0]?.publicId ?? null;
}

/** §5 account deletion: tombstone every character this user published. Returns
 *  the public ids, because the caller has to run the §5 cascade over them (a
 *  removed character takes its published images with it — slice 5c). */
export async function tombstoneUserCharacters(sourceUserId: string): Promise<string[]> {
  if (!isSafeId(sourceUserId)) return [];
  const rows = await db
    .update(publishedCharacter)
    .set({ removedAt: nowMs(), removedKind: "account" satisfies RemovalKind })
    .where(
      and(eq(publishedCharacter.sourceUserId, sourceUserId), isNull(publishedCharacter.removedAt)),
    )
    .returning({ publicId: publishedCharacter.publicId });
  return rows.map((r) => r.publicId);
}

/** The hero's "N chats" stat. Fire-and-forget from /start — a counter, not a
 *  ledger. <!-- ponytail: no per-visitor dedupe; slice 6 owns the counting
 *  contract for views and can apply the same rule here --> */
export async function bumpChatStarted(publicId: string): Promise<void> {
  if (!isSafeId(publicId)) return;
  await db
    .update(publishedCharacter)
    .set({ chatStartedCount: sql`${publishedCharacter.chatStartedCount} + 1` })
    .where(and(eq(publishedCharacter.publicId, publicId), liveOnly()));
}

/**
 * Unpublish BY CATALOG ID — the admin door's shape since §10 A2 (finding F6):
 * `DELETE /api/admin/community/characters/[id]` names the public thing being
 * taken down, not "the copy of it in my own library". That is not new authority
 * (moderation-remove already reaches anyone's), just an honest address: an
 * admin unpublishing something they did not publish used to be impossible to
 * express here. Returns false when nothing live matched.
 */
export async function archivePublishedByPublicId(publicId: string): Promise<boolean> {
  if (!isSafeId(publicId)) return false;
  const rows = await db
    .update(publishedCharacter)
    .set({ archivedAt: nowMs() })
    .where(and(eq(publishedCharacter.publicId, publicId), liveOnly()))
    .returning({ publicId: publishedCharacter.publicId });
  return rows.length > 0;
}

/** Sync an admin tag edit onto the live public entry (so Discover reflects it
 *  without forking the content-addressed card). No-op when not published. */
export async function setCatalogTags(
  sourceUserId: string,
  sourceLineageId: string,
  tags: string[] | null,
  /** The haystack recomputed over the new tags (`publishedSearchText`) — the
   *  tags are searchable, so an edit that left it stale would hide the new
   *  tag from search while showing it on the card. */
  searchText: string,
): Promise<void> {
  assertIds(sourceUserId, sourceLineageId);
  await db
    .update(publishedCharacter)
    .set({ tagsOverride: tags, searchText })
    .where(
      and(
        eq(publishedCharacter.sourceUserId, sourceUserId),
        eq(publishedCharacter.sourceLineageId, sourceLineageId),
        liveOnly(),
      ),
    );
}

/**
 * Admin curation: feature (or un-feature) a live catalog entry — decision 10's
 * *Featured* editorial layer, and what "Staff picks" on Discover now means.
 *
 * This replaced the card-level `favorite` flag, which came in on imported cards'
 * `extensions.fav` and had no toggle anywhere: whatever a card happened to carry
 * silently became curation. Now that Discover is user-generated, curation needs
 * a lever an admin can actually pull.
 *
 * Returns false when the entry isn't live (unknown, archived, tombstoned).
 */
export async function setCatalogFeatured(publicId: string, featured: boolean): Promise<boolean> {
  if (!isSafeId(publicId)) return false;
  const rows = await db
    .update(publishedCharacter)
    .set({ featuredAt: featured ? nowMs() : null })
    .where(and(eq(publishedCharacter.publicId, publicId), liveOnly()))
    .returning({ publicId: publishedCharacter.publicId });
  return rows.length > 0;
}

/** The source character REFS this user currently has LIVE on Discover — drives
 *  the "Published ✓" badge on the admin's own library grid. Refs, not lineage
 *  uuids, because the grid holds `Character.id` (§10 A2); the join is what keeps
 *  the badge from silently never matching. A published row whose lineage is gone
 *  simply drops out — there is no card left to badge. */
export async function listPublishedSourceRefs(sourceUserId: string): Promise<Set<string>> {
  if (!isSafeId(sourceUserId)) return new Set();
  const rows = await db
    .select({ ref: characterLineage.shortId })
    .from(publishedCharacter)
    .innerJoin(characterLineage, eq(characterLineage.id, publishedCharacter.sourceLineageId))
    .where(
      and(eq(publishedCharacter.sourceUserId, sourceUserId), liveOnly()),
    );
  return new Set(rows.map((r) => r.ref));
}
