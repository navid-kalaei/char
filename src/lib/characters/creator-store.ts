// The character creator's data layer — every later slice reads through here.
//
// Four contracts live here, and only here:
//   1. An IDEA is the user's sentence, verbatim and permanent. Submitting an
//      exact match REOPENS it — one atomic upsert on the (user_id, text) unique
//      index, so two tabs can't fork a twin.
//   2. A SUGGESTION's lifecycle is bookkeeping, never deletion: `skipped` is the
//      pick-rate signal and `dropped_dup` is the dedupe audit trail. "Never
//      reshown in-session" is a read filter (see `listSuggestions`).
//   3. A CAST MEMBER is the workflow identity of one character being built —
//      its `short_id` is the [memberRef] the URLs carry; the lineage it writes
//      into is storage, never identity, and never crosses the creator wire.
//   4. BIRTH is a visibility event: a lineage is UNBORN while a draft member
//      references it (`unbornLineageIds` is the ONE predicate), and unborn
//      characters are invisible product-wide — library, chat, studio, publish.
//      A character with no member row (blank editor, import) is born by
//      construction.
//
// Isolation (fragility rule 6): every read and mutation is scoped by userId,
// including the child tables — `creator_suggestion` / `creator_cast_member`
// carry a denormalized `user_id` precisely so no query has to trust a parent id
// it was handed. A ref that belongs to someone else is the SAME miss as one that
// doesn't exist.

import { randomUUID } from "crypto";
import { unstable_cache } from "next/cache";
import { visualIdentitySchema, type VisualIdentity } from "@/lib/images/visual-identity";
import { and, asc, count, desc, eq, inArray, lt, max, ne, or, sql, type Column } from "drizzle-orm";
import { db } from "@/db/index";
import {
  creatorCastMember,
  creatorDeal,
  creatorIdea,
  creatorPortraitBatch,
  creatorSuggestion,
} from "@/db/schema/creator";
import { characterCard, characterLineage, publishedCharacter } from "@/db/schema/character";
import { liveOnly as publishedLiveOnly } from "@/lib/characters/published-catalog";
import { characterAvatarUrl } from "@/lib/api-urls";
import { newPublicId, type ResolvedRef } from "@/lib/short-id";
import { nowMs } from "@/lib/now";
import { DISCOVER_REVALIDATE_SEC } from "@/lib/discover/discover-constants";
import { readSettings } from "@/lib/settings/settings";
import { resolveTaskExecution } from "@/lib/prompts/task-binding";
import { TASK_DEFS } from "@/lib/prompts/tasks";
import { dealCardQuote } from "@/lib/characters/creator-deal-price";
import { arrangeIdeas, type IdeaListView } from "@/lib/characters/idea-list-arrange";
import {
  buildIsWriting,
  buildSectionsSchema,
  creatorDealEstimate,
  CREATOR_LIST_LIMIT,
  suggestionTagsSchema,
  type CreatorBuildSections,
  type CreatorBuildStatus,
  type CreatorCastMemberWire,
  type CreatorChargeState,
  type CreatorIdeaDetailWire,
  type CreatorIdeaWire,
  type CreatorSuggestionConcept,
  type CreatorSuggestionStatus,
  type CreatorSuggestionWire,
} from "@/lib/characters/creator-schema";

/** How many cast avatars an idea row on the shelf shows. */
export const CAST_AVATAR_PREVIEW = 3;

/**
 * How stale `lastOpenedAt` must be before an open re-stamps it.
 *
 * The Suggestions screen POLLS `GET /api/creator/ideas/[ref]` while a deal is in
 * flight (the app's one live-update pattern), and that read "reopens" the idea —
 * so without a debounce every poll tick would be a write. The shelf no longer
 * SORTS on this column (see `listIdeas`), so the stale value is cosmetic; the
 * debounce is here purely to keep a watched idea from writing once a second.
 */
const TOUCH_DEBOUNCE_MS = 60_000;

/**
 * How long a skipped suggestion stays out of the deck — the data layer's reading
 * of "skipped suggestions aren't shown again THIS SESSION" (wireframe §02).
 *
 * A window, not a session id: nothing in this layer knows about sessions, and a
 * skip is a mood ("not this one, right now"), not a permanent verdict. The row
 * keeps `status = 'skipped'` forever regardless — that is the pick-rate signal —
 * so this only governs what the screen is allowed to show again.
 */
const SKIP_SESSION_MS = 30 * 60_000;

/** How many of the user's characters feed the dedupe context. A near-twin check
 *  is about the library you'd recognize, not an exhaustive scan — and the list
 *  is also clamped into a prompt variable. */
const LIBRARY_DEDUPE_LIMIT = 500;

export interface CreatorIdeaRow {
  id: string;
  shortId: string;
  userId: string;
  text: string;
  createdAt: number;
  lastOpenedAt: number;
}

/** A dealt concept plus where it landed. DERIVED from the concept schema, never
 *  re-typed (fragility rule 11): the two copies had to agree, and the day the
 *  concept gained `gender`/`age` the hand-written copy silently dropped them. */
export type CreatorSuggestionInput = CreatorSuggestionConcept & {
  /** `dealt` for a card that reached the user, `dropped_dup` for one the dealer
   *  suppressed before display (recorded, never charged). */
  status: Extract<CreatorSuggestionStatus, "dealt" | "dropped_dup">;
};

// ── Ideas ────────────────────────────────────────────────────────────────────

/**
 * Create the idea, or reopen the one this user already has for this exact
 * sentence. `text` is stored VERBATIM (callers pass it whitespace-trimmed — that
 * trim is the match key too); "" is a legitimate idea, the design's pure
 * inspiration mode, and one empty idea per user is the right answer.
 *
 * `reopened` is decided by identity, not by timestamps: a lost insert race
 * returns the EXISTING row's id, which is never the uuid we just minted.
 */
export async function createOrReopenIdea(
  userId: string,
  text: string,
): Promise<{ idea: CreatorIdeaRow; reopened: boolean }> {
  const now = nowMs();
  const fresh = randomUUID();
  const rows = await db
    .insert(creatorIdea)
    .values({
      id: fresh,
      shortId: newPublicId(),
      userId,
      text,
      createdAt: now,
      lastOpenedAt: now,
    })
    .onConflictDoUpdate({
      target: [creatorIdea.userId, creatorIdea.text],
      set: { lastOpenedAt: now },
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error("creator: idea upsert returned no row");
  return { idea: row, reopened: row.id !== fresh };
}

/** Resolve an idea URL ref (the humane short id — the only form URLs carry) to
 *  the caller's OWN idea. Scoped by userId: someone else's ref resolves to null,
 *  exactly like an unknown one. */
export async function resolveIdeaRef(userId: string, ref: string): Promise<ResolvedRef | null> {
  const rows = await db
    .select({ id: creatorIdea.id, shortId: creatorIdea.shortId })
    .from(creatorIdea)
    .where(and(eq(creatorIdea.userId, userId), eq(creatorIdea.shortId, ref)))
    .limit(1);
  return rows[0] ?? null;
}

/** One idea scoped to its owner, or null. */
export async function getIdea(userId: string, ideaId: string): Promise<CreatorIdeaRow | null> {
  const rows = await db
    .select()
    .from(creatorIdea)
    .where(and(eq(creatorIdea.userId, userId), eq(creatorIdea.id, ideaId)))
    .limit(1);
  return rows[0] ?? null;
}

/** Bump an idea to the top of the shelf (reopening it from its own row, where
 *  there is no sentence to re-submit). No-op for a foreign/unknown id, and a
 *  no-op again within `TOUCH_DEBOUNCE_MS` — see that constant: the detail read
 *  this rides on is also the poll target while a deal is dealing. */
export async function touchIdea(userId: string, ideaId: string): Promise<void> {
  const now = nowMs();
  await db
    .update(creatorIdea)
    .set({ lastOpenedAt: now })
    .where(
      and(
        eq(creatorIdea.userId, userId),
        eq(creatorIdea.id, ideaId),
        lt(creatorIdea.lastOpenedAt, now - TOUCH_DEBOUNCE_MS),
      ),
    );
}

/**
 * The "Your ideas" shelf: every idea NEWEST-FIRST, each with its rollups.
 *
 * "Newest" is `createdAt`, literally (wireframe §01: "every idea is kept
 * verbatim, newest first"). Deliberately NOT `lastOpenedAt` — reopening an idea
 * must not reshuffle the shelf under the user, so the order of the sentences you
 * typed is the order they stay in. `lastOpenedAt` is still recorded and still
 * ships on the wire; it just doesn't decide position.
 *
 * Four queries, never N+1 — the rollups are single GROUP BY / ordered scans over
 * the user's own rows, assembled in memory. A user has tens of ideas, not
 * thousands, so the assembly is cheaper than the round trips would be.
 */
export async function listIdeas(
  userId: string,
  opts?: { ideaId?: string; ideaIds?: readonly string[] },
): Promise<CreatorIdeaWire[]> {
  // Narrowing to one idea (the detail read) or one page of them (`listIdeaPage`)
  // keeps the rollups from scanning the whole shelf — same code path, same
  // shape, one predicate.
  const ids = opts?.ideaId ? [opts.ideaId] : opts?.ideaIds;
  const only = (col: Column) => (ids ? inArray(col, [...ids]) : undefined);
  const [ideas, suggestionRollup, buildRollup, liveDeals] = await Promise.all([
    db
      .select()
      .from(creatorIdea)
      .where(and(eq(creatorIdea.userId, userId), only(creatorIdea.id)))
      // `id` breaks ties on the ms timestamp so two ideas typed in the same
      // millisecond keep a fixed order between reads instead of swapping.
      .orderBy(desc(creatorIdea.createdAt), desc(creatorIdea.id)),
    db
      .select({
        ideaId: creatorSuggestion.ideaId,
        status: creatorSuggestion.status,
        n: count(),
      })
      .from(creatorSuggestion)
      .where(and(eq(creatorSuggestion.userId, userId), only(creatorSuggestion.ideaId)))
      .groupBy(creatorSuggestion.ideaId, creatorSuggestion.status),
    // Members come back as rows (not counts) because the shelf needs the first
    // three avatars in build order as well as the tallies — and because
    // "building" is `buildIsWriting(sections, charge)`, not a status tally: a
    // GROUP BY on `status` cannot tell a live pass from a refunded, stalled
    // DRAFT (they are the same row value by design). Both columns are small
    // JSONB/text on a scan the user-scoped index already drives.
    db
      .select({
        ideaId: creatorCastMember.ideaId,
        status: creatorCastMember.status,
        sections: creatorCastMember.sections,
        charge: creatorCastMember.charge,
        avatarHash: characterCard.avatarHash,
        cardId: characterLineage.currentCardId,
      })
      .from(creatorCastMember)
      .innerJoin(characterLineage, eq(characterLineage.id, creatorCastMember.lineageId))
      .leftJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
      .where(
        and(
          eq(creatorCastMember.userId, userId),
          only(creatorCastMember.ideaId),
        ),
      )
      .orderBy(asc(creatorCastMember.ideaId), asc(creatorCastMember.createdAt)),
    // Which ideas are still dealing. A boolean, not a count: the design promises
    // no number, and one live deal per idea is a DB invariant anyway
    // (creator_deal_live_uq).
    db
      .select({ ideaId: creatorDeal.ideaId })
      .from(creatorDeal)
      .where(
        and(
          eq(creatorDeal.userId, userId),
          eq(creatorDeal.status, "queued"),
          only(creatorDeal.ideaId),
        ),
      ),
  ]);

  const dealing = new Set(liveDeals.map((d) => d.ideaId));
  return ideas.map((idea) => {
    const suggestionCounts: CreatorIdeaWire["suggestionCounts"] = {};
    for (const r of suggestionRollup) {
      if (r.ideaId === idea.id) suggestionCounts[r.status] = r.n;
    }
    const builds = buildRollup.filter((b) => b.ideaId === idea.id);
    let readyCount = 0;
    let buildingCount = 0;
    let stalledCount = 0;
    for (const b of builds) {
      if (b.status === "ready") readyCount++;
      // The ONE predicate the sheet and the cast cell already answer with, so
      // three surfaces can never disagree about whether work is still coming.
      else if (buildIsWriting(buildSectionsSchema.parse(b.sections), b.charge)) buildingCount++;
      else stalledCount++;
    }
    return {
      ref: idea.shortId,
      text: idea.text,
      createdAt: idea.createdAt,
      lastOpenedAt: idea.lastOpenedAt,
      suggestionCounts,
      readyCount,
      buildingCount,
      stalledCount,
      castCount: builds.length,
      castAvatars: builds
        .slice(0, CAST_AVATAR_PREVIEW)
        .map((b) => (b.avatarHash ? characterAvatarUrl(b.cardId) : null)),
      dealing: dealing.has(idea.id),
    };
  });
}

/**
 * One page of /ideas (mobile M-24): searched, sorted and paged on the SERVER,
 * with full rollups for that page only. The search runs over the sentence AS
 * DISPLAYED (`{{user}}` → `userName`), which SQL can't see, so the arrangement
 * runs in JS over a light row per idea — `arrangeIdeas`, the same pure order
 * the client used to apply. `castCount` counts what `listIdeas` counts (members
 * with a lineage), so "Biggest cast" sorts by the number the row shows.
 */
export async function listIdeaPage(
  userId: string,
  view: IdeaListView,
  opts: { offset: number; limit: number; userName: string },
): Promise<{ items: CreatorIdeaWire[]; total: number; all: number }> {
  // ponytail: every idea's light row per page read; push search/sort into SQL
  // if a shelf ever reaches thousands.
  const light = await db
    .select({
      id: creatorIdea.id,
      ref: creatorIdea.shortId,
      text: creatorIdea.text,
      createdAt: creatorIdea.createdAt,
      lastOpenedAt: creatorIdea.lastOpenedAt,
      castCount: count(characterLineage.id),
    })
    .from(creatorIdea)
    .leftJoin(
      creatorCastMember,
      and(eq(creatorCastMember.ideaId, creatorIdea.id), eq(creatorCastMember.userId, userId)),
    )
    .leftJoin(characterLineage, eq(characterLineage.id, creatorCastMember.lineageId))
    .where(eq(creatorIdea.userId, userId))
    .groupBy(creatorIdea.id)
    // Same tie-break as `listIdeas`: a stable order under equal timestamps.
    .orderBy(desc(creatorIdea.createdAt), desc(creatorIdea.id));
  const arranged = arrangeIdeas(light, view, opts.userName);
  const page = arranged.slice(opts.offset, opts.offset + opts.limit);
  const rows = page.length ? await listIdeas(userId, { ideaIds: page.map((r) => r.id) }) : [];
  // `listIdeas` returns newest-first; put the page back in the arranged order.
  const byRef = new Map(rows.map((r) => [r.ref, r]));
  const items = page.flatMap((r) => byRef.get(r.ref) ?? []);
  return { items, total: arranged.length, all: light.length };
}

/** How many community sentences Spark's "Try:" row can shuffle through. */
const EXAMPLE_POOL = 24;

/**
 * Spark's "Try:" pool — sentences that went on to become a LIVE published
 * character, with who typed each. "Published" is the privacy line: an idea is
 * private text until its character is public, and by then the publish screen
 * has read the card built from it. Newest-published first, one row per
 * distinct (author, sentence). Uncached: `listExampleIdeas` is the door.
 */
export async function queryExampleIdeas(): Promise<{ userId: string; text: string }[]> {
  return db
    .select({ userId: creatorIdea.userId, text: creatorIdea.text })
    .from(publishedCharacter)
    .innerJoin(creatorCastMember, eq(creatorCastMember.lineageId, publishedCharacter.sourceLineageId))
    .innerJoin(creatorIdea, eq(creatorIdea.id, creatorCastMember.ideaId))
    .where(and(publishedLiveOnly(), ne(creatorIdea.text, "")))
    .groupBy(creatorIdea.userId, creatorIdea.text)
    .orderBy(desc(max(publishedCharacter.publishedAt)))
    .limit(EXAMPLE_POOL);
}

/** The pool for one account: everyone else's sentences. Cached on the Discover
 *  window because the shelf read polls every few seconds while a deal is live
 *  and this join walks every published creator character. The caller's own
 *  sentences come from their shelf (`listIdeas`), so they are dropped here. */
export async function listExampleIdeas(userId: string): Promise<string[]> {
  const rows = await unstable_cache(queryExampleIdeas, ["creator-example-ideas"], {
    revalidate: DISCOVER_REVALIDATE_SEC,
  })();
  return rows.filter((r) => r.userId !== userId).map((r) => r.text);
}

// ── Suggestions ──────────────────────────────────────────────────────────────

/**
 * Persist one dealt (or silently dropped) suggestion. Called per card as it
 * lands — the design promises no count, so nothing here batches.
 *
 * Returns null when `ideaId` isn't this user's idea, so a caller can never write
 * a suggestion onto someone else's shelf by passing a foreign id.
 */
export async function recordSuggestion(
  userId: string,
  ideaId: string,
  input: CreatorSuggestionInput,
): Promise<string | null> {
  if (!(await getIdea(userId, ideaId))) return null;
  const id = randomUUID();
  // Returns the humane SHORT ref, not the uuid: since §10 A2 that is the id the
  // whole suggestion surface speaks — `listSuggestions` exposes it as `id`, the
  // skip route addresses by it, and the build claim matches on it. One currency
  // in and out, so a caller cannot hold an id the next call will not accept.
  const shortId = newPublicId();
  await db.insert(creatorSuggestion).values({
    id,
    shortId,
    ideaId,
    userId,
    name: input.name,
    hook: input.hook,
    blurb: input.blurb,
    gender: input.gender,
    age: input.age,
    tags: input.tags,
    status: input.status,
    createdAt: nowMs(),
  });
  return shortId;
}

/** Move a suggestion's lifecycle forward (skip, pick, …). Returns false for a
 *  foreign/unknown id — the row is never deleted, only relabelled.
 *
 *  A skip also stamps `skippedAt`: the status is the permanent pick-rate signal,
 *  the timestamp is what `listSuggestions` ages out (SKIP_SESSION_MS). Re-skipping
 *  a re-admitted card re-stamps it, so the window restarts from the last skip. */
export async function setSuggestionStatus(
  userId: string,
  suggestionRef: string,
  status: CreatorSuggestionStatus,
): Promise<boolean> {
  const rows = await db
    .update(creatorSuggestion)
    .set({ status, ...(status === "skipped" ? { skippedAt: nowMs() } : {}) })
    .where(and(eq(creatorSuggestion.userId, userId), eq(creatorSuggestion.shortId, suggestionRef)))
    .returning({ id: creatorSuggestion.id });
  return rows.length > 0;
}

/**
 * One idea's suggestions in deal order — the newest `limit` of them.
 *
 * `dropped_dup` cards are omitted by default: they were suppressed before
 * display and exist only as the dedupe audit trail. Skipped ones are omitted for
 * `SKIP_SESSION_MS` and then re-enter the deck ("aren't shown again this
 * session", §02) — they stay in the table as pick-rate data throughout, which is
 * exactly why this is a filter and not a delete.
 */
export async function listSuggestions(
  userId: string,
  ideaId: string,
  opts?: { statuses?: readonly CreatorSuggestionStatus[]; limit?: number },
): Promise<CreatorSuggestionWire[]> {
  const explicit = opts?.statuses;
  const statuses = explicit ?? (["dealt", "picked"] as const);
  if (statuses.length === 0) return [];
  // An EXPLICIT status list is taken literally — the dedupe context and the
  // suite ask for exact lifecycle states and must not have the window applied.
  // The DEFAULT is "the deck": what's live, plus skips that have aged out.
  const visible = explicit
    ? inArray(creatorSuggestion.status, [...explicit])
    : or(
        inArray(creatorSuggestion.status, [...statuses]),
        and(
          eq(creatorSuggestion.status, "skipped"),
          lt(creatorSuggestion.skippedAt, nowMs() - SKIP_SESSION_MS),
        ),
      );
  const rows = await db
    .select({
      // §10 A2: the client-visible suggestion id IS the humane short ref — it is
      // the only thing the client does with it (the skip path and the build
      // body), so the internal uuid has no reason to leave the server.
      id: creatorSuggestion.shortId,
      name: creatorSuggestion.name,
      hook: creatorSuggestion.hook,
      blurb: creatorSuggestion.blurb,
      tags: creatorSuggestion.tags,
      status: creatorSuggestion.status,
      memberRef: creatorCastMember.shortId,
    })
    .from(creatorSuggestion)
    // The cast member's ref, when this suggestion was built. LEFT join: an
    // unpicked suggestion has no member, and that is the common case.
    .leftJoin(creatorCastMember, eq(creatorCastMember.suggestionId, creatorSuggestion.id))
    .where(
      and(eq(creatorSuggestion.userId, userId), eq(creatorSuggestion.ideaId, ideaId), visible),
    )
    // Newest-first + LIMIT is what keeps a forever-growing idea from growing the
    // poll payload with it (CREATOR_LIST_LIMIT); the screen wants deal order, so
    // the slice is reversed below. `id` breaks ties on the ms timestamp, so the
    // LIMIT boundary is stable across polls instead of arbitrary.
    .orderBy(desc(creatorSuggestion.createdAt), desc(creatorSuggestion.id))
    .limit(opts?.limit ?? CREATOR_LIST_LIMIT);
  rows.reverse();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    hook: r.hook,
    blurb: r.blurb,
    tags: suggestionTagsSchema.parse(r.tags),
    status: r.status,
    memberRef: r.memberRef ?? null,
  }));
}

// ── Cast members ─────────────────────────────────────────────────────────────

/** A cast member's identity pair, as mints and resolvers hand it around. */
export interface CastMemberRef {
  id: string;
  shortId: string;
}

/**
 * Create the cast member for a character being built from this idea — the row
 * that makes an interrupted build a resumable draft instead of a lost tab, and
 * the identity every cast URL carries. The caller creates the lineage first
 * (the member's private storage); this mints the member, stamps its provenance
 * and marks the source suggestion `picked`, in ONE transaction so a member can
 * never exist without its suggestion being labelled.
 *
 * `suggestionRef` is null for the "build my idea as written" escape hatch.
 * Returns null unless BOTH the idea and the lineage are this user's — the row
 * carries a denormalized user_id, so validating only one of them would let a
 * caller stamp their own provenance onto someone else's character. A lineage
 * that already has a member returns the EXISTING member (resume), never a twin
 * (the lineage unique index is the guard).
 */
export async function createCastMember(
  userId: string,
  args: { lineageId: string; ideaId: string; suggestionRef?: string | null },
): Promise<CastMemberRef | null> {
  const owned = await db
    .select({ id: characterLineage.id })
    .from(characterLineage)
    .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, args.lineageId)))
    .limit(1);
  if (owned.length === 0) return null;
  if (!(await getIdea(userId, args.ideaId))) return null;
  // The caller names the suggestion by its humane SHORT ref (§10 A2 — the one
  // currency the whole suggestion surface speaks). The FK column stores the
  // internal id, so resolve it here rather than making every caller hold both.
  // Scoped by userId: a foreign ref simply does not resolve.
  let suggestionId: string | null = null;
  if (args.suggestionRef) {
    const found = await db
      .select({ id: creatorSuggestion.id })
      .from(creatorSuggestion)
      .where(
        and(
          eq(creatorSuggestion.userId, userId),
          eq(creatorSuggestion.shortId, args.suggestionRef),
        ),
      )
      .limit(1);
    suggestionId = found[0]?.id ?? null;
    if (!suggestionId) return null;
  }
  const now = nowMs();
  return await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(creatorCastMember)
      .values({
        id: randomUUID(),
        shortId: newPublicId(),
        lineageId: args.lineageId,
        userId,
        ideaId: args.ideaId,
        suggestionId,
        status: "draft",
        sections: {},
        createdAt: now,
        updatedAt: now,
      })
      // Resuming an abandoned build re-enters the same member rather than
      // failing or minting a second identity for the same character.
      .onConflictDoNothing({ target: creatorCastMember.lineageId })
      .returning({ id: creatorCastMember.id, shortId: creatorCastMember.shortId });
    let member = inserted[0] ?? null;
    if (!member) {
      const existing = await tx
        .select({ id: creatorCastMember.id, shortId: creatorCastMember.shortId })
        .from(creatorCastMember)
        .where(
          and(
            eq(creatorCastMember.userId, userId),
            eq(creatorCastMember.lineageId, args.lineageId),
          ),
        )
        .limit(1);
      member = existing[0] ?? null;
    }
    if (!member) return null;
    if (suggestionId) {
      await tx
        .update(creatorSuggestion)
        .set({ status: "picked" })
        .where(
          and(
            eq(creatorSuggestion.userId, userId),
            eq(creatorSuggestion.id, suggestionId),
          ),
        );
    }
    return member;
  });
}

/**
 * Put a suggestion back in the deck after the build it was picked for delivered
 * NOTHING and was refunded.
 *
 * The pick is claimed the moment a build starts (`enqueueBuilds`, and the
 * transaction above) and nothing used to hand it back — so a totally-failed
 * build ATE its card permanently: the deck (`status === "dealt"`) emptied, and
 * with an empty deck the Suggestions screen's primary Build button is disabled
 * with nothing to select. An idea whose every card had been picked, some of
 * them for builds that failed, was a dead end you could only leave by paying
 * for a fresh hand. The money already says the build never happened
 * (`charge = 'refunded'`); the deck now says it too.
 *
 * Guarded on `picked` so it can never resurrect a card the user SKIPPED, and
 * never fires twice. The member row is deliberately KEPT — re-picking re-enters
 * it through its lineage (see `lineageForSuggestion`) instead of minting a
 * second character for the same card.
 */
export async function releaseSuggestionPick(
  userId: string,
  suggestionId: string,
): Promise<void> {
  await db
    .update(creatorSuggestion)
    .set({ status: "dealt" })
    .where(
      and(
        eq(creatorSuggestion.userId, userId),
        eq(creatorSuggestion.id, suggestionId),
        eq(creatorSuggestion.status, "picked"),
      ),
    );
}

/** The lineage a suggestion's cast member ALREADY writes into, if one exists —
 *  what makes a re-pick after `releaseSuggestionPick` resume the same character
 *  instead of minting a twin (a second lineage would orphan the first, still
 *  counted in `castCount` and still sitting on the cast page). */
export async function lineageForSuggestion(
  userId: string,
  suggestionId: string,
): Promise<string | null> {
  const rows = await db
    .select({ lineageId: creatorCastMember.lineageId })
    .from(creatorCastMember)
    .where(
      and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.suggestionId, suggestionId)),
    )
    .limit(1);
  return rows[0]?.lineageId ?? null;
}

/** Where a character came from: the idea it was built under, as the two things
 *  a surface needs to SHOW it and REUSE it — the verbatim sentence and the
 *  humane ref every creator URL carries. */
export interface OriginIdea {
  ideaRef: string;
  text: string;
}

/**
 * The origin idea of each lineage that has one, keyed by lineage id. A character
 * with no member row (blank editor, import, clone) is simply absent — a missing
 * key is "not built from an idea", never an error. Scoped by userId on BOTH
 * tables (rule 6): the member's owner and the idea's owner are the caller, so a
 * foreign lineage id resolves to nothing even if it were guessed.
 */
export async function originIdeasByLineage(
  userId: string,
  lineageIds: string[],
): Promise<Map<string, OriginIdea>> {
  if (lineageIds.length === 0) return new Map();
  const rows = await db
    .select({
      lineageId: creatorCastMember.lineageId,
      ideaRef: creatorIdea.shortId,
      text: creatorIdea.text,
    })
    .from(creatorCastMember)
    .innerJoin(creatorIdea, eq(creatorIdea.id, creatorCastMember.ideaId))
    .where(
      and(
        eq(creatorCastMember.userId, userId),
        eq(creatorIdea.userId, userId),
        inArray(creatorCastMember.lineageId, lineageIds),
      ),
    );
  return new Map(rows.map((r) => [r.lineageId, { ideaRef: r.ideaRef, text: r.text }] as const));
}

/** One lineage's origin idea, or null when it was not built from one. */
export async function originIdeaForLineage(
  userId: string,
  lineageId: string,
): Promise<OriginIdea | null> {
  return (await originIdeasByLineage(userId, [lineageId])).get(lineageId) ?? null;
}

/** Resolve a member URL ref (the humane short id — the only form URLs carry) to
 *  the caller's OWN cast member. Scoped by userId: someone else's ref resolves
 *  to null, exactly like an unknown one. */
export async function resolveMemberRef(userId: string, ref: string): Promise<ResolvedRef | null> {
  const rows = await db
    .select({ id: creatorCastMember.id, shortId: creatorCastMember.shortId })
    .from(creatorCastMember)
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.shortId, ref)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The ONE resolution every /ideas/[ideaRef]/cast/[memberRef] route runs: both
 * refs resolved userId-scoped, AND the member must belong to that idea — the
 * canonical-URL rule. A mismatched pair is the SAME null as an unknown ref
 * (never a redirect: a redirect would leak that the member exists under some
 * other idea).
 */
export async function resolveCastMember(
  userId: string,
  ideaRef: string,
  memberRef: string,
): Promise<CastMemberRow | null> {
  const rows = await db
    .select()
    .from(creatorCastMember)
    .innerJoin(creatorIdea, eq(creatorIdea.id, creatorCastMember.ideaId))
    .where(
      and(
        eq(creatorCastMember.userId, userId),
        eq(creatorCastMember.shortId, memberRef),
        eq(creatorIdea.shortId, ideaRef),
      ),
    )
    .limit(1);
  return castMemberRow(rows[0]?.creator_cast_member);
}

/** Update a member's status and/or per-section state. Sections are REPLACED, not
 *  merged — the pipeline owns the whole map and writes it as one value, so there
 *  is no read-modify-write to lose. Returns false for a foreign/unknown member. */
export async function setBuildState(
  userId: string,
  memberId: string,
  patch: { status?: CreatorBuildStatus; sections?: CreatorBuildSections },
): Promise<boolean> {
  const rows = await db
    .update(creatorCastMember)
    .set({
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.sections ? { sections: patch.sections } : {}),
      updatedAt: nowMs(),
    })
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)))
    .returning({ id: creatorCastMember.id });
  return rows.length > 0;
}

/** One cast member's workflow row, or null for a foreign/unknown id. */
export interface CastMemberRow {
  id: string;
  shortId: string;
  ideaId: string;
  lineageId: string;
  suggestionId: string | null;
  status: CreatorBuildStatus;
  sections: CreatorBuildSections;
  /** The editable one-line appearance the description stage landed, or null
   *  before it lands. Read by the portrait batches AND by the studio's
   *  character sheet (audit ST2). */
  look: string | null;
  /** The pinned visual identity (images/visual-identity.ts); null on a
   *  pre-visual build. The studio renders its prompts' identity half from it. */
  visual: VisualIdentity | null;
  /** The canonical reference image (the current avatar's generated_image id),
   *  or null. Resolved — ownership, liveness, hash — at use, never trusted raw. */
  referenceImageId: string | null;
}

/** Record which generated image is the member's canonical reference — called
 *  from the ONE avatar-apply core (images/library.ts applyImageAsAvatar). 0 rows
 *  for a hand-made/imported character (no cast member) is the expected no-op. */
export async function setMemberReferenceImage(
  userId: string,
  lineageId: string,
  imageId: string,
): Promise<boolean> {
  const rows = await db
    .update(creatorCastMember)
    .set({ referenceImageId: imageId, updatedAt: nowMs() })
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.lineageId, lineageId)))
    .returning({ id: creatorCastMember.id });
  return rows.length > 0;
}

export async function getMember(userId: string, memberId: string): Promise<CastMemberRow | null> {
  const rows = await db
    .select()
    .from(creatorCastMember)
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)))
    .limit(1);
  return castMemberRow(rows[0]);
}

/** The member writing INTO a lineage, or null when the character has none (a
 *  blank-editor or imported character — born by construction). The chat-page
 *  gate and the publish gate resolve a lineage to its member through this. */
export async function getMemberByLineage(
  userId: string,
  lineageId: string,
): Promise<CastMemberRow | null> {
  const rows = await db
    .select()
    .from(creatorCastMember)
    .where(
      and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.lineageId, lineageId)),
    )
    .limit(1);
  return castMemberRow(rows[0]);
}

function castMemberRow(row: typeof creatorCastMember.$inferSelect | undefined): CastMemberRow | null {
  if (!row) return null;
  return {
    id: row.id,
    shortId: row.shortId,
    ideaId: row.ideaId,
    lineageId: row.lineageId,
    suggestionId: row.suggestionId,
    status: row.status,
    sections: buildSectionsSchema.parse(row.sections),
    look: row.look,
    visual: (() => {
      const v = visualIdentitySchema.safeParse(row.visual);
      return v.success ? v.data : null;
    })(),
    referenceImageId: row.referenceImageId,
  };
}

/** One idea's cast, NEWEST FIRST — the cast page, newest `limit` members.
 *  Newest-first because the page's "More" button sits in the header: the
 *  arriving placeholder and the members it produces land directly under it,
 *  not below the fold of a long cast. Drafts are included: a still-building
 *  member is a card that fills in, never a hidden one. The row's `castCount`
 *  remains the true total. */
export async function listCast(
  userId: string,
  ideaId: string,
  opts?: { limit?: number },
): Promise<CreatorCastMemberWire[]> {
  const rows = await db
    .select({
      memberRef: creatorCastMember.shortId,
      characterRef: characterLineage.shortId,
      // The card is the ONLY place a character's name lives (content-addressed
      // bytes); reading it here keeps the cast from duplicating it into a
      // creator-owned column that would go stale on the next edit.
      name: sql<string | null>`${characterCard.card}->>'name'`,
      // The cast card's italic line. Same reason as `name`: the card is the only
      // place it lives (`data.extensions.identity`, written by the Identity
      // stage), so reading it here keeps the cast from caching a copy that goes
      // stale the moment the user ✎-edits the hook.
      hook: sql<
        string | null
      >`${characterCard.card}->'data'->'extensions'->'identity'->>'hook'`,
      avatarHash: characterCard.avatarHash,
      cardId: characterLineage.currentCardId,
      status: creatorCastMember.status,
      sections: creatorCastMember.sections,
      charge: creatorCastMember.charge,
      suggestionId: creatorCastMember.suggestionId,
      createdAt: creatorCastMember.createdAt,
    })
    .from(creatorCastMember)
    .innerJoin(characterLineage, eq(characterLineage.id, creatorCastMember.lineageId))
    .leftJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.ideaId, ideaId)))
    // Same cap story as `listSuggestions`: newest-first + LIMIT keeps the
    // newest N, with the member id as the stable tie-break. Unlike that one the
    // order is NOT reversed back — the wire is newest-first (see the doc above).
    .orderBy(desc(creatorCastMember.createdAt), desc(creatorCastMember.id))
    .limit(opts?.limit ?? CREATOR_LIST_LIMIT);
  return rows.map((r) => ({
    memberRef: r.memberRef,
    // The character exists to the product only once BORN (status ready) — the
    // ref stays off the wire until then, so nothing can link to an unborn one.
    characterRef: r.status === "ready" ? r.characterRef : null,
    // A build that hasn't written Identity yet has no name — the sheet shows its
    // placeholder, so "" is honest where a fake name would not be.
    name: r.name ?? "",
    hook: r.hook ?? "",
    avatarHash: r.avatarHash ?? null,
    // The AVATAR route, never /img/<hash> — that one is the generated-image
    // gate and 404s for any avatar without a live `generated_image` row.
    avatarPath: r.avatarHash ? characterAvatarUrl(r.cardId) : null,
    status: r.status,
    sections: buildSectionsSchema.parse(r.sections),
    charge: r.charge,
    suggestionId: r.suggestionId,
    createdAt: r.createdAt,
  }));
}

/**
 * THE birth predicate — every lineage the user owns that is UNBORN: a draft
 * cast member is still writing into it. Product surfaces exclude these
 * everywhere a character can be seen or acted on (library via `listCharacters`,
 * the chat pages, the publish core); a lineage with no member row is born by
 * construction, which is exactly what makes blank-editor and imported
 * characters immediately visible.
 *
 * Owner-scoped (rule 6) and index-backed by `creator_cast_member_user_idx`.
 */
export async function unbornLineageIds(userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ lineageId: creatorCastMember.lineageId })
    .from(creatorCastMember)
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.status, "draft")));
  return new Set(rows.map((r) => r.lineageId));
}

/**
 * The birth predicate for ONE lineage, resolved to the sheet's address: when
 * the lineage is unborn (a draft member is still writing into it), returns the
 * refs its sheet URL needs; null when the character is born (or has no member
 * at all — blank-editor/imported characters). The chat pages redirect through
 * this, so typing a chat URL for an unborn character resumes its build instead
 * of opening a half-written room.
 */
export async function unbornSheetRefs(
  userId: string,
  lineageId: string,
): Promise<{ ideaRef: string; memberRef: string } | null> {
  const rows = await db
    .select({ memberRef: creatorCastMember.shortId, ideaRef: creatorIdea.shortId })
    .from(creatorCastMember)
    .innerJoin(creatorIdea, eq(creatorIdea.id, creatorCastMember.ideaId))
    .where(
      and(
        eq(creatorCastMember.userId, userId),
        eq(creatorCastMember.lineageId, lineageId),
        eq(creatorCastMember.status, "draft"),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** Everything the Suggestions + Cast screens read for one idea, in one call. */
export async function getIdeaDetail(
  userId: string,
  ideaId: string,
): Promise<CreatorIdeaDetailWire | null> {
  const idea = await getIdea(userId, ideaId);
  if (!idea) return null;
  const [suggestions, cast, shelf, estimate, lastDeal] = await Promise.all([
    listSuggestions(userId, ideaId),
    listCast(userId, ideaId),
    // The rollup shape the shelf row uses — same query, so the Cast screen and
    // the shelf can't disagree about what "cast · 3" counts.
    listIdeas(userId, { ideaId }),
    // The "＋ more · est. ✦" price. Computed from the SERVER-read cap, the same
    // value the deal route will enforce, so the button can never advertise a
    // ceiling the dealer won't honour.
    readDealEstimate(userId),
    db
      .select({ failure: creatorDeal.failure, status: creatorDeal.status, autoBuild: creatorDeal.autoBuild })
      .from(creatorDeal)
      .where(and(eq(creatorDeal.userId, userId), eq(creatorDeal.ideaId, ideaId)))
      .orderBy(desc(creatorDeal.createdAt))
      .limit(1),
  ]);
  const row = shelf[0];
  if (!row) return null;
  const latest = lastDeal[0];
  return {
    idea: row,
    suggestions,
    cast,
    estimate,
    lastDealFailure: latest?.failure ?? null,
    // The newest deal IS the live one when there is one (one live per idea).
    autoDealing: latest?.status === "queued" && latest.autoBuild,
  };
}

/** The per-card estimate + the user's sticky cap, as the buttons render it.
 *  Reads settings server-side — the cap is a spend ceiling, never a client
 *  hint. The estimate is `dealCardQuote` on the user's BOUND nominee model
 *  (task→model binding), the same quote enqueueDeal gates on; cards are
 *  charged cost-plus, so it is an estimate, never a price. */
export async function readDealEstimate(userId: string) {
  const settings = await readSettings(userId);
  const exec = await resolveTaskExecution({
    task: "creator_suggestion",
    def: TASK_DEFS.creator_suggestion,
    settings,
    userId,
  });
  const boundId = exec.kind === "managed" ? exec.bound?.id : undefined;
  // Empty idea/avoid: the index has no idea to render, and the avoid list is
  // capped (AVOID_PROMPT_LIMIT) — the run-time hold is sized from the real prompt.
  const quote = await dealCardQuote(boundId ?? null, { idea: "", angle: "-", avoid: "" });
  // An unpriceable model is an outage, never "est. $0.00" (fragility rule 7).
  if (!quote) throw new Error("creator_suggestion: no priceable model for the deal estimate");
  return creatorDealEstimate(settings.creatorMaxSuggestions, quote.estimateMicro);
}

// ── Dedupe context ───────────────────────────────────────────────────────────

/** One known character/concept the dealer must not serve a near-twin of. */
export interface DedupeSubject {
  name: string;
  tags: string[];
}

/**
 * The user's library, as dedupe material: "shuffles don't serve near-twins of
 * characters you already have" (wireframe §02). Names and tags come from the
 * CARD, never a creator-owned copy, for the same reason `listCast` reads them
 * there — an edit must not leave the dedupe check arguing with the library.
 *
 * `tags_override` wins when set: that is the tag list the user actually sees.
 */
export async function libraryDedupeContext(userId: string): Promise<DedupeSubject[]> {
  const rows = await db
    .select({
      name: sql<string | null>`${characterCard.card}->>'name'`,
      tags: sql<unknown>`coalesce(${characterLineage.tagsOverride}, ${characterCard.card}->'tags')`,
    })
    .from(characterLineage)
    .innerJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
    .where(eq(characterLineage.userId, userId))
    .orderBy(desc(characterLineage.addedAt))
    .limit(LIBRARY_DEDUPE_LIMIT);
  return rows.map((r) => ({ name: r.name ?? "", tags: suggestionTagsSchema.parse(r.tags) }));
}

/** Everything already dealt (or built) under ONE idea, as dedupe material.
 *  `dropped_dup` is deliberately excluded: it was never shown, so re-dealing
 *  that concept is a fresh card, not a repeat. */
export async function ideaDedupeContext(
  userId: string,
  ideaId: string,
): Promise<DedupeSubject[]> {
  // Explicitly NOT the screen's cap: dedupe must see everything this idea has
  // already produced, or a big cast starts getting near-twins of its own oldest
  // members. Same ceiling as the library half.
  const [suggestions, cast] = await Promise.all([
    listSuggestions(userId, ideaId, {
      statuses: ["dealt", "picked", "skipped"],
      limit: LIBRARY_DEDUPE_LIMIT,
    }),
    listCast(userId, ideaId, { limit: LIBRARY_DEDUPE_LIMIT }),
  ]);
  return [
    ...suggestions.map((s) => ({ name: s.name, tags: s.tags })),
    ...cast.map((c) => ({ name: c.name, tags: [] })),
  ];
}

// ── Erasure ──────────────────────────────────────────────────────────────────

/**
 * Delete every creator row for a user. Called by the deferred account-content
 * erasure (account-erasure.ts): an idea is a sentence the person typed and a
 * suggestion is prose written about it, so both are conversation-grade content,
 * not library metadata. Suggestions and builds CASCADE off the idea.
 *
 * Idempotent (plain DELETEs keyed on user_id), so a retry after a mid-way crash
 * is safe — the property the whole erasure sweep depends on.
 */
export async function deleteCreatorDataForUser(userId: string): Promise<void> {
  // Portrait batches first (they FK the member), then members: members cascade
  // off `creator_idea` too, but also off `character_lineage`, which erasure
  // does not touch — so deleting them explicitly keeps the wipe complete
  // regardless of which parent survives.
  await db.delete(creatorPortraitBatch).where(eq(creatorPortraitBatch.userId, userId));
  await db.delete(creatorCastMember).where(eq(creatorCastMember.userId, userId));
  await db.delete(creatorSuggestion).where(eq(creatorSuggestion.userId, userId));
  await db.delete(creatorIdea).where(eq(creatorIdea.userId, userId));
}
