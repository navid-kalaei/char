// Character Creator v2 — the data layer every later slice reads through
// (docs/design_handoff_character_creator/, wireframe sections 01 / 02 / 05b).
//
// Three contracts live here, and only here:
//   1. An IDEA is the user's sentence, verbatim and permanent. Submitting an
//      exact match REOPENS it — one atomic upsert on the (user_id, text) unique
//      index, so two tabs can't fork a twin.
//   2. A SUGGESTION's lifecycle is bookkeeping, never deletion: `skipped` is the
//      pick-rate signal and `dropped_dup` is the dedupe audit trail. "Never
//      reshown in-session" is a read filter (see `listSuggestions`).
//   3. The CAST is a GROUP BY over `creator_build`, not new state — which is why
//      a character can only ever belong to the idea it was built from, and why
//      deleting the character (FK cascade) removes the cell rather than orphaning it.
//
// Isolation (fragility rule 6): every read and mutation is scoped by userId,
// including the child tables — `creator_suggestion` / `creator_build` carry a
// denormalized `user_id` precisely so no query has to trust a parent id it was
// handed. A ref that belongs to someone else is the SAME miss as one that
// doesn't exist.

import { randomUUID } from "crypto";
import { and, asc, count, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "@/db/index";
import {
  creatorBuild,
  creatorDeal,
  creatorIdea,
  creatorPortraitBatch,
  creatorSuggestion,
} from "@/db/schema/creator";
import { characterCard, characterLineage } from "@/db/schema/character";
import { characterAvatarUrl } from "@/lib/app-urls";
import { newPublicId, type ResolvedRef } from "@/lib/short-id";
import { nowMs } from "@/lib/now";
import { readSettings } from "@/lib/settings/settings";
import { resolveTaskExecution } from "@/lib/prompts/task-binding";
import { TASK_DEFS } from "@/lib/prompts/tasks";
import {
  buildSectionsSchema,
  creatorDealEstimate,
  CREATOR_LIST_LIMIT,
  SUGGESTION_PRICE_MICRO,
  SUGGESTION_PRICES_MICRO,
  suggestionTagsSchema,
  type CreatorBuildSections,
  type CreatorBuildStatus,
  type CreatorCastMemberWire,
  type CreatorChargeState,
  type CreatorIdeaDetailWire,
  type CreatorIdeaWire,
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

export interface CreatorSuggestionInput {
  name: string;
  hook: string;
  blurb: string;
  tags: string[];
  /** `dealt` for a card that reached the user, `dropped_dup` for one the dealer
   *  suppressed before display (recorded, never charged). */
  status: Extract<CreatorSuggestionStatus, "dealt" | "dropped_dup">;
}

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
  opts?: { ideaId?: string },
): Promise<CreatorIdeaWire[]> {
  // Narrowing to one idea keeps the detail read (which needs the same rollup)
  // from scanning the whole shelf — same code path, same shape, one predicate.
  const only = opts?.ideaId;
  const [ideas, suggestionRollup, buildRollup, liveDeals] = await Promise.all([
    db
      .select()
      .from(creatorIdea)
      .where(and(eq(creatorIdea.userId, userId), only ? eq(creatorIdea.id, only) : undefined))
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
      .where(and(eq(creatorSuggestion.userId, userId), only ? eq(creatorSuggestion.ideaId, only) : undefined))
      .groupBy(creatorSuggestion.ideaId, creatorSuggestion.status),
    // Builds come back as rows (not counts) because the shelf needs the first
    // three avatars in build order as well as the tallies.
    db
      .select({
        ideaId: creatorBuild.ideaId,
        status: creatorBuild.status,
        avatarHash: characterCard.avatarHash,
        cardId: characterLineage.currentCardId,
      })
      .from(creatorBuild)
      .innerJoin(characterLineage, eq(characterLineage.id, creatorBuild.lineageId))
      .leftJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
      .where(and(eq(creatorBuild.userId, userId), only ? eq(creatorBuild.ideaId, only) : undefined))
      .orderBy(asc(creatorBuild.ideaId), asc(creatorBuild.createdAt)),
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
          only ? eq(creatorDeal.ideaId, only) : undefined,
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
    const buildCounts: CreatorIdeaWire["buildCounts"] = {};
    for (const b of builds) buildCounts[b.status] = (buildCounts[b.status] ?? 0) + 1;
    return {
      ref: idea.shortId,
      text: idea.text,
      createdAt: idea.createdAt,
      lastOpenedAt: idea.lastOpenedAt,
      suggestionCounts,
      buildCounts,
      castCount: builds.length,
      castAvatars: builds
        .slice(0, CAST_AVATAR_PREVIEW)
        .map((b) => (b.avatarHash ? characterAvatarUrl(b.cardId) : null)),
      dealing: dealing.has(idea.id),
    };
  });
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
  await db.insert(creatorSuggestion).values({
    id,
    ideaId,
    userId,
    name: input.name,
    hook: input.hook,
    blurb: input.blurb,
    tags: input.tags,
    status: input.status,
    createdAt: nowMs(),
  });
  return id;
}

/** Move a suggestion's lifecycle forward (skip, pick, …). Returns false for a
 *  foreign/unknown id — the row is never deleted, only relabelled.
 *
 *  A skip also stamps `skippedAt`: the status is the permanent pick-rate signal,
 *  the timestamp is what `listSuggestions` ages out (SKIP_SESSION_MS). Re-skipping
 *  a re-admitted card re-stamps it, so the window restarts from the last skip. */
export async function setSuggestionStatus(
  userId: string,
  suggestionId: string,
  status: CreatorSuggestionStatus,
): Promise<boolean> {
  const rows = await db
    .update(creatorSuggestion)
    .set({ status, ...(status === "skipped" ? { skippedAt: nowMs() } : {}) })
    .where(and(eq(creatorSuggestion.userId, userId), eq(creatorSuggestion.id, suggestionId)))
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
      id: creatorSuggestion.id,
      name: creatorSuggestion.name,
      hook: creatorSuggestion.hook,
      blurb: creatorSuggestion.blurb,
      tags: creatorSuggestion.tags,
      status: creatorSuggestion.status,
      characterRef: characterLineage.shortId,
    })
    .from(creatorSuggestion)
    // The cast card's ref, when this suggestion was built. LEFT joins: an
    // unpicked suggestion has no build, and that is the common case.
    .leftJoin(creatorBuild, eq(creatorBuild.suggestionId, creatorSuggestion.id))
    .leftJoin(characterLineage, eq(characterLineage.id, creatorBuild.lineageId))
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
    characterRef: r.characterRef ?? null,
  }));
}

// ── Builds (the cast) ────────────────────────────────────────────────────────

/**
 * Record that a character is being built from this idea — the row that makes an
 * interrupted build a resumable DRAFT instead of a lost tab. The caller creates
 * the lineage first (the character exists from build start); this stamps its
 * provenance and marks the source suggestion `picked`, in ONE transaction so a
 * cast member can never exist without its suggestion being labelled.
 *
 * `suggestionId` is null for the "build my idea as written" escape hatch.
 * Returns false unless BOTH the idea and the character are this user's — the
 * row carries a denormalized user_id, so validating only one of them would let
 * a caller stamp their own provenance onto someone else's character.
 */
export async function startBuild(
  userId: string,
  args: { lineageId: string; ideaId: string; suggestionId?: string | null },
): Promise<boolean> {
  const owned = await db
    .select({ id: characterLineage.id })
    .from(characterLineage)
    .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, args.lineageId)))
    .limit(1);
  if (owned.length === 0) return false;
  if (!(await getIdea(userId, args.ideaId))) return false;
  const now = nowMs();
  await db.transaction(async (tx) => {
    await tx
      .insert(creatorBuild)
      .values({
        lineageId: args.lineageId,
        userId,
        ideaId: args.ideaId,
        suggestionId: args.suggestionId ?? null,
        status: "draft",
        sections: {},
        createdAt: now,
        updatedAt: now,
      })
      // Resuming an abandoned build re-enters the same row rather than failing.
      .onConflictDoNothing();
    if (args.suggestionId) {
      await tx
        .update(creatorSuggestion)
        .set({ status: "picked" })
        .where(
          and(
            eq(creatorSuggestion.userId, userId),
            eq(creatorSuggestion.id, args.suggestionId),
          ),
        );
    }
  });
  return true;
}

/** Update a build's status and/or per-section state. Sections are REPLACED, not
 *  merged — slice 3 owns the whole map and writes it as one value, so there is
 *  no read-modify-write to lose. Returns false for a foreign/unknown lineage. */
export async function setBuildState(
  userId: string,
  lineageId: string,
  patch: { status?: CreatorBuildStatus; sections?: CreatorBuildSections },
): Promise<boolean> {
  const rows = await db
    .update(creatorBuild)
    .set({
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.sections ? { sections: patch.sections } : {}),
      updatedAt: nowMs(),
    })
    .where(and(eq(creatorBuild.userId, userId), eq(creatorBuild.lineageId, lineageId)))
    .returning({ lineageId: creatorBuild.lineageId });
  return rows.length > 0;
}

/** The build row for one character, or null. The library's DRAFT label and the
 *  "resume this build" entry point both read this. */
export async function getBuild(
  userId: string,
  lineageId: string,
): Promise<{
  lineageId: string;
  ideaId: string;
  suggestionId: string | null;
  status: CreatorBuildStatus;
  sections: CreatorBuildSections;
} | null> {
  const rows = await db
    .select()
    .from(creatorBuild)
    .where(and(eq(creatorBuild.userId, userId), eq(creatorBuild.lineageId, lineageId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    lineageId: row.lineageId,
    ideaId: row.ideaId,
    suggestionId: row.suggestionId,
    status: row.status,
    sections: buildSectionsSchema.parse(row.sections),
  };
}

/** One idea's cast, in build order — the 05b grid, newest `limit` members.
 *  Drafts are included: a still-building character is a cell that fills in,
 *  never a hidden one. The row's `castCount` remains the true total. */
export async function listCast(
  userId: string,
  ideaId: string,
  opts?: { limit?: number },
): Promise<CreatorCastMemberWire[]> {
  const rows = await db
    .select({
      characterRef: characterLineage.shortId,
      // The card is the ONLY place a character's name lives (content-addressed
      // bytes); reading it here keeps the cast from duplicating it into a
      // creator-owned column that would go stale on the next edit.
      name: sql<string | null>`${characterCard.card}->>'name'`,
      // The 05b cell's italic line. Same reason as `name`: the card is the only
      // place it lives (`data.extensions.identity`, written by the Identity
      // stage), so reading it here keeps the cast from caching a copy that goes
      // stale the moment the user ✎-edits the hook.
      hook: sql<
        string | null
      >`${characterCard.card}->'data'->'extensions'->'identity'->>'hook'`,
      avatarHash: characterCard.avatarHash,
      cardId: characterLineage.currentCardId,
      status: creatorBuild.status,
      sections: creatorBuild.sections,
      charge: creatorBuild.charge,
      suggestionId: creatorBuild.suggestionId,
      createdAt: creatorBuild.createdAt,
    })
    .from(creatorBuild)
    .innerJoin(characterLineage, eq(characterLineage.id, creatorBuild.lineageId))
    .leftJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
    .where(and(eq(creatorBuild.userId, userId), eq(creatorBuild.ideaId, ideaId)))
    // Same cap story as `listSuggestions`: newest-first + LIMIT, reversed back
    // into build order, with the lineage id as the stable tie-break.
    .orderBy(desc(creatorBuild.createdAt), desc(creatorBuild.lineageId))
    .limit(opts?.limit ?? CREATOR_LIST_LIMIT);
  rows.reverse();
  return rows.map((r) => ({
    characterRef: r.characterRef,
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
 * Every UNFINISHED build the user owns, keyed by lineage id — the library's
 * pending/DRAFT overlay (§05b: "My characters is the one place every in-flight
 * build is visible … no separate jobs queue").
 *
 * Only `draft` rows: a finished build is just a character, and the grid already
 * renders it. The two columns are exactly what `buildIsWriting` needs, so the
 * library, the cast grid and the sheet all answer "still building?" the same
 * way. Owner-scoped (rule 6) and index-backed by `creator_build_user_idx`.
 */
export async function listDraftBuilds(
  userId: string,
): Promise<Map<string, { sections: CreatorBuildSections; charge: CreatorChargeState | null }>> {
  const rows = await db
    .select({
      lineageId: creatorBuild.lineageId,
      sections: creatorBuild.sections,
      charge: creatorBuild.charge,
    })
    .from(creatorBuild)
    .where(and(eq(creatorBuild.userId, userId), eq(creatorBuild.status, "draft")));
  return new Map(
    rows.map((r) => [
      r.lineageId,
      { sections: buildSectionsSchema.parse(r.sections), charge: r.charge },
    ]),
  );
}

/** Everything the Suggestions + Cast screens read for one idea, in one call. */
export async function getIdeaDetail(
  userId: string,
  ideaId: string,
): Promise<CreatorIdeaDetailWire | null> {
  const idea = await getIdea(userId, ideaId);
  if (!idea) return null;
  const [suggestions, cast, shelf, estimate] = await Promise.all([
    listSuggestions(userId, ideaId),
    listCast(userId, ideaId),
    // The rollup shape the shelf row uses — same query, so the Cast screen and
    // the shelf can't disagree about what "cast · 3" counts.
    listIdeas(userId, { ideaId }),
    // The "＋ more · est. ✦" price. Computed from the SERVER-read cap, the same
    // value the deal route will enforce, so the button can never advertise a
    // ceiling the dealer won't honour.
    readDealEstimate(userId),
  ]);
  const row = shelf[0];
  if (!row) return null;
  return { idea: row, suggestions, cast, estimate };
}

/** The deal price + the user's sticky cap, as the buttons render it. Reads
 *  settings server-side — the cap is a spend ceiling, never a client hint. The
 *  price is the user's BOUND nominee model's per-card price (task→model
 *  binding), resolved through the same resolver enqueueDeal freezes from, so
 *  the button's "est." can never disagree with what the row will bill. */
export async function readDealEstimate(userId: string) {
  const settings = await readSettings(userId);
  const exec = await resolveTaskExecution({
    task: "creator_suggestion",
    def: TASK_DEFS.creator_suggestion,
    settings,
    userId,
  });
  const boundId = exec.kind === "managed" ? exec.bound?.id : undefined;
  const priceMicro = (boundId ? SUGGESTION_PRICES_MICRO[boundId]?.priceMicro : undefined) ?? SUGGESTION_PRICE_MICRO;
  return creatorDealEstimate(settings.creatorMaxSuggestions, priceMicro);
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
  // Builds first: they cascade off `creator_idea` too, but also off
  // `character_lineage`, which erasure does not touch — so deleting them
  // explicitly keeps the wipe complete regardless of which parent survives.
  // Portrait batches likewise hang off the lineage, not the idea.
  await db.delete(creatorPortraitBatch).where(eq(creatorPortraitBatch.userId, userId));
  await db.delete(creatorBuild).where(eq(creatorBuild.userId, userId));
  await db.delete(creatorSuggestion).where(eq(creatorSuggestion.userId, userId));
  await db.delete(creatorIdea).where(eq(creatorIdea.userId, userId));
}
