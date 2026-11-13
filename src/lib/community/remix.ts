/**
 * Character remix (community architecture §3.1 "Remix", Epic H — slice 5b).
 *
 * A remix is the character-shaped twin of the chat fork (4b): a published
 * character is COPIED into the remixer's own editable library, private until
 * they publish it, carrying a permanent credit back to the original.
 *
 * Three properties are the whole feature, and each is a property of the DATA,
 * not of a code path that has to remember:
 *
 *  1. **Provenance is stamped once and pins the SOURCE VERSION** (H1). The
 *     `character_remix` row is written at remix time and never updated, so the
 *     original publishing v4 tomorrow can neither reach into the copy (the
 *     lineage sits on the v3 card) nor rewrite what the copy says it came from.
 *  2. **The row outlives everything around it.** No FKs: the source publication
 *     can be tombstoned and the remixer can delete their own character — the
 *     chain keeps its trail either way (§1.3).
 *  3. **A remix must have DIVERGED before it can be published** (H2). The
 *     gate is the publish-time `cardPublishedElsewhere` check on the card's
 *     `body_hash` (content + portrait, name stripped — published-catalog.ts),
 *     deliberately not a constraint: sameness is legal to *have*, only illegal
 *     to publish, and it is resolved inline rather than by a refusal. The name
 *     is NOT an axis: a rename-only remix chain filled the catalog with
 *     byte-identical copies (2026-09-15).
 *
 * Multiple remixes of one character are legitimate, but an UNTOUCHED copy is
 * reused rather than minted again (`existingUntouchedRemix`): ten taps used to
 * be ten identical library entries. Once the copy has been edited, remixing
 * again is a fresh copy — that is the persona-copy rule relaxed, not adopted.
 */

import { and, eq, isNull, sql } from "drizzle-orm";
import { characterEditorUrl } from "@/lib/app-urls";
import { alias } from "drizzle-orm/pg-core";
import {
  db,
  characterCard,
  characterLineage,
  characterRemix,
  publishedCharacter,
  publishedCharacterVersion,
} from "@/db/index";
import {
  addPointer,
  createLineage,
  getCard,
  getLineage,
  setLineageUnlock,
} from "@/lib/characters/character-store";
import { canUseCharacter } from "@/lib/community/character-unlocks";
import type { PriceView } from "@/lib/community/character-pricing";
import { parseStoredCard } from "@/lib/characters/characters";
import {
  getPublishedCharacterRow,
  getVersionCardId,
  liveOnly as catalogLive,
} from "@/lib/characters/published-catalog";
import {
  publishedCardColumns,
  toPublishedCards,
  type PublishedCharacterCard,
} from "@/lib/characters/published-cards";
import { notifyTargetOwner } from "@/lib/community/notifications";
import { characterUrl } from "@/lib/community/urls";
import { nowMs } from "@/lib/now";

/** How far a lineage/family walk follows the chain. The graph is acyclic by
 *  construction (a remix's source is published BEFORE the remix exists, and the
 *  row is never updated), so this is a backstop against pathological data — and
 *  the reason every recursive read below is bounded. */
const MAX_CHAIN_DEPTH = 12;

/** How many ancestors the lineage section can render before the middle collapses
 *  into "via N remixes" (H4: origin and parent ALWAYS show). */
export const LINEAGE_VISIBLE = 2;

// ── The remix action (H1) ────────────────────────────────────────────────────

export type RemixResult =
  | {
      ok: true;
      lineageId: string;
      lineageRef: string;
      name: string;
      editUrl: string;
      sourceSeq: number;
      /** The caller already held an UNTOUCHED copy of this source: that one is
       *  handed back, nothing was minted, nobody was notified. */
      reused: boolean;
    }
  | { ok: false; code: "not_found"; message: string }
  /** A PAID character the caller has not unlocked — nothing is written. */
  | { ok: false; code: "locked"; message: string; price: PriceView }
  /** The caller's own publication. `editUrl` is their private copy to edit
   *  instead — null when they deleted it (the publication outlives it). */
  | { ok: false; code: "own_character"; message: string; editUrl: string | null };

/** Every edit publishes as a new version, so the owner never needs a remix of
 *  their own character. Said once, here, and shown by both the API refusal and
 *  the character page (which hides the button for the owner). */
export const OWN_CHARACTER_MESSAGE =
  "This is your own character, so there's nothing to remix. Open it in your library and edit it — every edit you publish becomes a new version of the same character, and nothing gets duplicated.";

/**
 * The caller's existing remix of `publicId` that is STILL the untouched copy
 * (current card = the source's pinned card). One join: the lineage (owner-scoped)
 * × its remix stamp. An edited copy no longer matches `current_card_id`, so it
 * never comes back here — remixing again after editing is a fresh copy.
 */
async function existingUntouchedRemix(
  userId: string,
  publicId: string,
  cardId: string,
): Promise<{ id: string; shortId: string } | null> {
  const rows = await db
    .select({ id: characterLineage.id, shortId: characterLineage.shortId })
    .from(characterLineage)
    .innerJoin(characterRemix, eq(characterRemix.lineageId, characterLineage.id))
    .where(
      and(
        eq(characterLineage.userId, userId),
        eq(characterLineage.currentCardId, cardId),
        eq(characterRemix.sourcePublicId, publicId),
      ),
    )
    .orderBy(sql`${characterRemix.at} DESC`)
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Remix a live published character into `userId`'s own library.
 *
 * Pins the CURRENT published version: the copy is of what the remixer is looking
 * at, and `source_version_seq` records exactly which bytes that was. There is no
 * "remix version N" entry point — the timeline's job is chatting old versions
 * (decision 18), and a remix of a superseded version is a product question
 * nobody has asked.
 *
 * Mints a NEW lineage unless the user already holds an UNTOUCHED remix of this
 * source (`existingUntouchedRemix`) — then that one comes back. A plain clone
 * of the same card is still never reused: identity is what the remix stamps,
 * and reusing a clone would retro-stamp a copy they made for some other reason.
 * <!-- ponytail: the new lineage's `source` is "public" (the bytes did come from
 *      the catalog) rather than a new "remix" OwnedSource — a fourth source value
 *      would ripple through trust, filters and labels to say something the
 *      character_remix row already says. -->
 */
export async function remixCharacter(userId: string, publicId: string): Promise<RemixResult> {
  const gone = {
    ok: false,
    code: "not_found",
    message: "That character isn't available to remix.",
  } as const;

  // Live only, like the fork gate: a tombstoned or admin-archived publication is
  // not something new copies get made from (existing remixes keep working — the
  // stamped rows are what §1.3 preserves).
  const row = await getPublishedCharacterRow(publicId);
  if (!row || row.archived || row.removedKind !== null) return gone;

  // Your own publication: the lineage behind it is already yours, and every
  // edit you publish is a new version of it — a remix would only be a duplicate
  // with a credit back to yourself. The page hides the button for the owner;
  // this is the backstop for a direct call. (Same branch clone has.)
  if (row.sourceUserId === userId) {
    const own = await getLineage(userId, row.sourceLineageId);
    return {
      ok: false,
      code: "own_character",
      message: OWN_CHARACTER_MESSAGE,
      editUrl: own ? characterEditorUrl(own.shortId) : null,
    };
  }

  // The paywall (the owner returned above). A remix of a paid character is the
  // buyer's PRIVATE copy: stamped with the unlock, and the stamp is what stops
  // it being published (`paid_source`).
  const access = await canUseCharacter(userId, row);
  if (!access.ok) {
    return { ok: false, code: "locked", message: "Unlock this character to remix it.", price: access.price };
  }

  const seq = row.currentSeq;
  const cardId = (await getVersionCardId(publicId, seq)) ?? row.cardId;
  const record = await getCard(cardId);
  const name = record ? (parseStoredCard(record.card)?.name ?? null) : null;
  if (!name) return gone; // a card we can't resolve is not a character we can copy

  const untouched = await existingUntouchedRemix(userId, publicId, cardId);
  if (untouched) {
    if (access.unlockId) await setLineageUnlock(userId, untouched.id, access.unlockId);
    return {
      ok: true,
      lineageId: untouched.id,
      lineageRef: untouched.shortId,
      name,
      sourceSeq: seq,
      editUrl: characterEditorUrl(untouched.shortId),
      reused: true,
    };
  }

  const now = nowMs();
  await addPointer(userId, cardId, "public", now);
  const { id: lineageId, shortId: lineageRef } = await createLineage(
    userId,
    cardId,
    "public",
    now,
    undefined,
    access.unlockId,
  );
  await db.insert(characterRemix).values({
    lineageId,
    sourcePublicId: publicId,
    sourceVersionSeq: seq,
    at: now,
  });

  // Slice 6b: the original's creator hears that someone took a copy — the
  // private half of the loop (the public half, `remix_published`, fires from the
  // publish core). The entry points at THEIR character, which is the only page
  // that exists at this moment: the remix is a private draft.
  await notifyTargetOwner({
    kind: "remixed",
    targetKind: "character",
    targetId: publicId,
    actorUserId: userId,
  });

  return {
    ok: true,
    lineageId,
    // The remix's humane ref, handed out explicitly rather than left for a
    // caller to scrape back out of `editUrl` — since §10 A2 this is the id its
    // own API calls (rename, publish) address, so it is data, not decoration.
    lineageRef,
    name,
    sourceSeq: seq,
    // Straight into the editor (H1: "copies the character into the user's own
    // editable characters and opens the editor") — the remix is only worth
    // anything once it diverges, and the H2 gate will insist on it anyway.
    // Canonical humane ref (§7.1), so the hop never bounces through the 308.
    editUrl: characterEditorUrl(lineageRef),
    reused: false,
  };
}

// ── Provenance reads ─────────────────────────────────────────────────────────

/** What a remixed lineage was taken from, resolved down to the frozen bytes. */
export interface RemixSource {
  sourcePublicId: string;
  /** The published version the copy pins (never moves). */
  seq: number;
  at: number;
  /** The source's name AT that version — provenance, so it never restates a
   *  later rename. Version rows are never deleted, so this always resolves. */
  name: string;
  /** The source version's avatar content hash (the other half of the H2 gate). */
  avatarHash: string | null;
  /** The card that version pins — what the public-avatar route serves. */
  cardId: string;
  /** The original's creator, for the badge's "by @handle" half. NULL when the
   *  original's catalog row is gone entirely (the badge then names the character
   *  only — H3: it shrinks, it never disappears). */
  sourceUserId: string | null;
  url: string;
}

/** The parent catalog row, joined for its creator. LEFT, and unfiltered by
 *  liveness: provenance outlives the publication it points at. */
const parentCatalog = alias(publishedCharacter, "parent_catalog");

/**
 * The frozen bytes an edge points at, resolved IN the edge query rather than by
 * two lookups per row — Discover asks for the whole live catalog at once, and a
 * per-row `getVersionCardId` + `getCard` made that 2N round-trips.
 *
 * Both joins are INNER, which is the same drop the per-row resolver did: an edge
 * whose version row or card can't be resolved is not a source anyone can render.
 * Neither carries a liveness predicate (the old call passed `includeRemoved`):
 * a tombstoned original still has to name itself in a chain (§1.3), even though
 * its own page is a stub. Both are PK lookups — `(public_id, seq)` and `card_id`.
 */
const pinnedVersion = and(
  eq(publishedCharacterVersion.publicId, characterRemix.sourcePublicId),
  eq(publishedCharacterVersion.seq, characterRemix.sourceVersionSeq),
);
const pinnedCard = eq(characterCard.cardId, publishedCharacterVersion.cardId);

/** The provenance columns both edge queries select — one shape in, one source
 *  out (rule 3: the two used to spell the resolution separately). */
const edgeColumns = {
  sourcePublicId: characterRemix.sourcePublicId,
  seq: characterRemix.sourceVersionSeq,
  at: characterRemix.at,
  sourceUserId: parentCatalog.sourceUserId,
  cardId: characterCard.cardId,
  card: characterCard.card,
  avatarHash: characterCard.avatarHash,
};

/** One joined edge row → its display fields. Pure; `card` is jsonb, so it goes
 *  through `parseStoredCard` (rule 4) and a card we can't parse is dropped. */
function toRemixSource(row: {
  sourcePublicId: string;
  seq: number;
  at: number;
  sourceUserId: string | null;
  cardId: string;
  card: unknown;
  avatarHash: string | null;
}): RemixSource | null {
  const name = parseStoredCard(row.card)?.name;
  if (!name) return null;
  return {
    sourcePublicId: row.sourcePublicId,
    seq: row.seq,
    at: row.at,
    sourceUserId: row.sourceUserId,
    name,
    avatarHash: row.avatarHash,
    cardId: row.cardId,
    url: characterUrl(row.sourcePublicId, name),
  };
}

/**
 * The remix provenance of one of the caller's OWN lineages — scoped through
 * `character_lineage.user_id`, so another account's lineage id resolves to null
 * like every other private read. Null = this character isn't a remix.
 */
export async function remixSourceForLineage(
  userId: string,
  lineageId: string,
): Promise<RemixSource | null> {
  const rows = await db
    .select(edgeColumns)
    .from(characterRemix)
    .innerJoin(characterLineage, eq(characterLineage.id, characterRemix.lineageId))
    .innerJoin(publishedCharacterVersion, pinnedVersion)
    .innerJoin(characterCard, pinnedCard)
    .leftJoin(parentCatalog, eq(parentCatalog.publicId, characterRemix.sourcePublicId))
    .where(and(eq(characterRemix.lineageId, lineageId), eq(characterLineage.userId, userId)))
    .limit(1);
  const row = rows[0];
  return row ? toRemixSource(row) : null;
}

/**
 * The same read for MANY of the caller's own lineages at once — the library
 * grid's §10.2 pre-check (`avatarProvenanceByLineage`) asks about every card
 * on the page, and a per-row `remixSourceForLineage` would be N round-trips.
 * Keyed by lineage id; a lineage that isn't a remix is simply absent.
 */
export async function remixSourcesForLineages(
  userId: string,
  lineageIds: string[],
): Promise<Map<string, RemixSource>> {
  const unique = [...new Set(lineageIds)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ lineageId: characterRemix.lineageId, ...edgeColumns })
    .from(characterRemix)
    .innerJoin(characterLineage, eq(characterLineage.id, characterRemix.lineageId))
    .innerJoin(publishedCharacterVersion, pinnedVersion)
    .innerJoin(characterCard, pinnedCard)
    .leftJoin(parentCatalog, eq(parentCatalog.publicId, characterRemix.sourcePublicId))
    // ONE array param, never `inArray` (see remixSourcesFor).
    .where(
      and(
        sql`${characterRemix.lineageId} = ANY(${sql.param(unique)}::text[])`,
        eq(characterLineage.userId, userId),
      ),
    );
  const out = new Map<string, RemixSource>();
  for (const r of rows) {
    const source = toRemixSource(r);
    if (source) out.set(r.lineageId, source);
  }
  return out;
}

/**
 * Batch "which of these published characters are remixes, and of what" — the
 * badge on Discover cards (H3) and on the character page hero.
 *
 * The join is `published_character.source_lineage_id = character_remix.lineage_id`:
 * lineage ids are random surrogates (globally unique), so this is 1:1 without
 * needing a user id on the remix row.
 */
export async function remixSourcesFor(
  publicIds: string[],
): Promise<Map<string, RemixSource>> {
  const unique = [...new Set(publicIds)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ child: publishedCharacter.publicId, ...edgeColumns })
    .from(characterRemix)
    .innerJoin(
      publishedCharacter,
      eq(publishedCharacter.sourceLineageId, characterRemix.lineageId),
    )
    .innerJoin(publishedCharacterVersion, pinnedVersion)
    .innerJoin(characterCard, pinnedCard)
    .leftJoin(parentCatalog, eq(parentCatalog.publicId, characterRemix.sourcePublicId))
    // ONE array param (`= ANY($1::text[])`), never `inArray`: Discover passes the
    // whole live catalog, and n placeholders hard-fail past ~4.5k (profiles.ts).
    .where(sql`${publishedCharacter.publicId} = ANY(${sql.param(unique)}::text[])`);
  // Pure assembly — the frozen name/avatar rode along on each row, so this is the
  // WHOLE query count for a Discover-sized batch (js-index-maps).
  const out = new Map<string, RemixSource>();
  for (const r of rows) {
    const source = toRemixSource(r);
    if (source) out.set(r.child, source);
  }
  return out;
}

/** One published character's remix source, or null. */
export async function remixSourceFor(publicId: string): Promise<RemixSource | null> {
  return (await remixSourcesFor([publicId])).get(publicId) ?? null;
}

/**
 * The ancestry of a published character, nearest parent FIRST (H4). Bounded by
 * `MAX_CHAIN_DEPTH`; the UI renders parent + origin and collapses the middle.
 * Each hop is one indexed lookup and real chains are one or two long, so this is
 * a loop rather than a recursive CTE — the depth cap is the reason it can be.
 */
export async function lineageAncestors(publicId: string): Promise<RemixSource[]> {
  const chain: RemixSource[] = [];
  const seen = new Set<string>([publicId]);
  let current = publicId;
  for (let i = 0; i < MAX_CHAIN_DEPTH; i++) {
    const parent = await remixSourceFor(current);
    // `seen` is belt-and-braces: the graph cannot cycle (see MAX_CHAIN_DEPTH),
    // but a cycle here would be an infinite page render, not a wrong number.
    if (!parent || seen.has(parent.sourcePublicId)) break;
    chain.push(parent);
    seen.add(parent.sourcePublicId);
    current = parent.sourcePublicId;
  }
  return chain;
}

// ── The Remixes shelf + family stats (H4 / H5) ───────────────────────────────

/**
 * The published remixes OF one character (the mirror of 4b's Continuations
 * shelf). Direct children only — the shelf answers "who made a version of this",
 * while `familyStats` answers "how big did this get".
 *
 * Ranked by chats: the shelf's job (H5) is to funnel traffic to the ones people
 * actually use, including the ones that outgrew the original.
 */
export async function listRemixes(
  publicId: string,
  limit = 6,
): Promise<PublishedCharacterCard[]> {
  const rows = await db
    .select(publishedCardColumns)
    .from(characterRemix)
    .innerJoin(
      publishedCharacter,
      eq(publishedCharacter.sourceLineageId, characterRemix.lineageId),
    )
    .where(
      and(
        eq(characterRemix.sourcePublicId, publicId),
        catalogLive(),
      ),
    )
    .orderBy(sql`${publishedCharacter.chatStartedCount} DESC, ${publishedCharacter.publishedAt} DESC`)
    .limit(limit);

  // Shared resolver (a remix shelf row and a profile row are the same card):
  // a row whose card can't be resolved is dropped, never a nameless tile.
  return toPublishedCards(rows);
}

export interface FamilyStats {
  /** LIVE published descendants at any depth, excluding the seeds themselves. */
  remixes: number;
  /** Chats started across the whole family, seeds INCLUDED — "look what I
   *  started" is the original creator's number, so it counts their own too. */
  chats: number;
}

/**
 * Aggregate the remix family below one or more published characters (H5).
 *
 * ONE recursive walk, seeded with every id the caller cares about: the character
 * page passes its own id, the profile passes all of the creator's — so a profile
 * headline costs one query no matter how many characters (or descendants) it has.
 * Only LIVE rows count; a tombstoned remix keeps its chain (§1.3) but is not a
 * thing anyone can go and use.
 */
export async function familyStats(publicIds: string[]): Promise<FamilyStats> {
  const unique = [...new Set(publicIds)].filter(Boolean);
  if (unique.length === 0) return { remixes: 0, chats: 0 };
  // UNION (not UNION ALL) dedupes: a diamond is impossible today, but a node
  // visited twice would double-count chats, which is the kind of wrong nobody
  // notices. Depth-capped for the same reason as the loop above.
  const rows = await db.execute<{ remixes: string; chats: string }>(sql`
    WITH RECURSIVE family AS (
      SELECT unnest(${sql.param(unique)}::text[]) AS public_id, 0 AS depth
      UNION
      SELECT pc.public_id, f.depth + 1
      FROM family f
      JOIN character_remix cr ON cr.source_public_id = f.public_id
      JOIN published_character pc ON pc.source_lineage_id = cr.lineage_id
      WHERE f.depth < ${MAX_CHAIN_DEPTH}
        AND pc.archived_at IS NULL
        AND pc.removed_at IS NULL
    )
    SELECT
      count(*) FILTER (WHERE f.depth > 0) AS remixes,
      COALESCE(sum(pc.chat_started_count), 0) AS chats
    FROM family f
    JOIN published_character pc ON pc.public_id = f.public_id
    WHERE pc.archived_at IS NULL AND pc.removed_at IS NULL
  `);
  const row = rows.rows[0];
  return {
    remixes: Number(row?.remixes ?? 0),
    chats: Number(row?.chats ?? 0),
  };
}
