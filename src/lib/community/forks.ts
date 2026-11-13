/**
 * Forking a published chat (community architecture §3.2 "Fork", B3 — slice 4b).
 *
 * A fork is the READ side of publishing turned back into private writing: the
 * frozen transcript up to a branch point is COPIED into a brand-new private chat
 * owned by the forker, who then continues it as themselves, with their own
 * persona, model and wallet. Nothing about the source publication changes except
 * a denormalized `fork_count`.
 *
 * Three things make it correct rather than just "copy some rows":
 *
 *  1. **The pinned version travels, not the current one** (decision 4). The chat
 *     pins `published_chat.character_card_id` — the exact immutable snapshot the
 *     original was written against — so a later character edit (a new catalog
 *     card, a new published version) can never reach into a fork. This is why the
 *     catalog gate below matches on `character_public_id`, NOT on the card: the
 *     character must still be publicly available, but the BYTES the fork gets are
 *     the frozen ones.
 *  2. **The forker needs an entitlement to those bytes.** Chat resolves cards
 *     from the caller's own account (`getCharacterSnapshot`), so the fork
 *     materialises a lineage + pointer at the pinned card, exactly as
 *     `clonePublicCharacter` does for `/start/[id]` — reusing an existing
 *     public-sourced lineage on that same snapshot when there is one.
 *  3. **One flow, two entry points.** "Fork & continue" is branch-at-the-end;
 *     "Branch from here" is branch-at-seq. They differ only in the branch point,
 *     so there is exactly one server path (and one confirm modal) rather than
 *     two that drift.
 *
 * A later publish of the fork stamps `fork_of_published_chat_id`/`fork_point_seq`
 * from the private chat's columns — that, and nothing else, is what puts it in
 * the source's Continuations shelf (see `publishChat`).
 */

import { and, asc, desc, eq, isNull, lte, sql } from "drizzle-orm";
import { chatUrl } from "@/lib/app-urls";
import {
  db,
  chat as chatTable,
  publishedChat,
  publishedChatMessage,
  publishedCharacter,
} from "@/db/index";
import {
  addPointer,
  createLineage,
  findLineagesByCurrentCard,
  getLineage,
  setLineageUnlock,
} from "@/lib/characters/character-store";
import { getCatalogEntry } from "@/lib/characters/published-catalog";
import { canUseCharacter } from "@/lib/community/character-unlocks";
import type { PriceView } from "@/lib/community/character-pricing";
import { createForkedChat } from "@/lib/chat/chats";
import { notifyTargetOwner } from "@/lib/community/notifications";
import { liveOnly as chatLive } from "@/lib/community/published-chats";
import { attributionUsers } from "@/lib/community/profiles";
import { isPublicId } from "@/lib/short-id";
import { publishedChatUrl } from "@/lib/community/urls";
import type { StoredRole } from "@/lib/inference/message-roles";
import { nowMs } from "@/lib/now";

// ── Fork ─────────────────────────────────────────────────────────────────────

export type ForkChatResult =
  | { ok: true; chatId: string; lineageId: string; url: string; carriedMessages: number }
  | {
      ok: false;
      code: "not_found" | "character_unavailable" | "bad_branch_point";
      message: string;
    }
  /** The story's character is PAID and the caller has not unlocked it. Reading
   *  the story stays free; a fork hands over the card, so it is a use. */
  | { ok: false; code: "locked"; message: string; price: PriceView; characterPublicId: string };

/**
 * Fork a published chat into a new private chat for `userId`.
 *
 * `seq` is the frozen 1-based branch point — everything AFTER it is left behind.
 * Omit it (or pass null) for "fork from the end", which carries the whole
 * transcript. Forking your OWN story is allowed: it is a private continuation of
 * something already public, and there is nothing to protect from yourself.
 */
export async function forkPublishedChat(
  userId: string,
  publicId: string,
  seq: number | null,
): Promise<ForkChatResult> {
  if (!isPublicId(publicId)) {
    return { ok: false, code: "not_found", message: "That story isn't available." };
  }

  // 1. The source must be LIVE. A tombstoned publication cannot be forked: its
  // transcript is gone as far as readers are concerned, and the fork chain it
  // already has is exactly what the tombstone preserves.
  const sourceRows = await db
    .select({
      publicId: publishedChat.publicId,
      title: publishedChat.title,
      characterPublicId: publishedChat.characterPublicId,
      characterCardId: publishedChat.characterCardId,
      messageCount: publishedChat.messageCount,
    })
    .from(publishedChat)
    .where(and(eq(publishedChat.publicId, publicId), chatLive()))
    .limit(1);
  const source = sourceRows[0];
  if (!source) {
    return { ok: false, code: "not_found", message: "That story isn't available." };
  }

  // 2. The character must still be publicly available (matched by catalog
  // identity, not by card — see the header note: the pinned card is deliberately
  // allowed to be an older snapshot than the catalog's current one).
  // `getCatalogEntry` is the full liveness predicate (`liveOnly()`): this used
  // to check `archived_at` alone, so a tombstoned character still passed.
  const character = await getCatalogEntry(source.characterPublicId);
  if (!character) {
    return {
      ok: false,
      code: "character_unavailable",
      message: "This story's character is no longer available, so it can't be continued.",
    };
  }
  // 2b. The paywall. An unlock covers every version, the pinned one included.
  const access = await canUseCharacter(userId, character);
  if (!access.ok) {
    return {
      ok: false,
      code: "locked",
      message: "Unlock this story's character to continue it.",
      price: access.price,
      characterPublicId: character.publicId,
    };
  }

  // 3. Branch point. `null` = the end; anything outside the frozen transcript is
  // a bad request, not a silent clamp (a clamp would quietly fork a different
  // story than the one the user confirmed).
  const branchPoint = seq ?? source.messageCount;
  if (!Number.isInteger(branchPoint) || branchPoint < 1 || branchPoint > source.messageCount) {
    return { ok: false, code: "bad_branch_point", message: "That branch point isn't in this story." };
  }

  // 4. Copy the frozen transcript up to (and including) the branch point.
  // Timestamps are minted fresh, ascending, ending at now: the fork is new
  // activity in the forker's history, and the frozen rows carry no times.
  const frozen = await db
    .select({ role: publishedChatMessage.role, content: publishedChatMessage.content })
    .from(publishedChatMessage)
    .where(
      and(
        eq(publishedChatMessage.publishedChatId, publicId),
        lte(publishedChatMessage.seq, branchPoint),
      ),
    )
    .orderBy(asc(publishedChatMessage.seq));
  const now = nowMs();
  const messages = frozen.map((m, i) => ({
    // The role CHECK pins the column to StoredRole; narrow per row, never cast wide.
    role: m.role as StoredRole,
    content: m.content,
    at: now - (frozen.length - i),
  }));
  if (messages.length === 0) {
    // Only reachable if the parent row and its messages disagree — the FK makes
    // that a bug, not a user state. Fail as not_found rather than create an
    // empty chat that claims to be a fork.
    return { ok: false, code: "not_found", message: "That story isn't available." };
  }

  // 5. Entitlement to the PINNED card: reuse an existing public-sourced lineage
  // on that exact snapshot, else mint one.
  // <!-- ponytail: a user who already owns a NEWER version of the character gets a
  //      second library entry pinned to the older snapshot. Correct (the fork must
  //      compose against what the story was written with) and matches
  //      clonePublicCharacter's reuse rule; merge them only if library clutter
  //      actually shows up. -->
  const existing = (await findLineagesByCurrentCard(userId, source.characterCardId)).find(
    (l) => l.source === "public",
  );
  let lineageId = existing?.id;
  let lineageRef = existing?.shortId;
  if (!lineageId) {
    await addPointer(userId, source.characterCardId, "public", now);
    const made = await createLineage(userId, source.characterCardId, "public", now, undefined, access.unlockId);
    lineageId = made.id;
    lineageRef = made.shortId;
  } else if (access.unlockId && existing?.unlockId !== access.unlockId) {
    await setLineageUnlock(userId, lineageId, access.unlockId);
  }

  const created = await createForkedChat(userId, {
    lineageId,
    cardId: source.characterCardId,
    title: source.title,
    messages,
    forkedFromPublishedChatId: publicId,
    forkedFromSeq: branchPoint,
  });

  // 6. The denormalized counter. Deliberately AFTER the chat exists and outside
  // its transaction: an uncounted fork is a cosmetic undercount, whereas a
  // counted-but-uncreated fork would advertise a continuation that never
  // happened. Private forks count too — the count is "how many people took this
  // somewhere", and Continuations lists only the ones they chose to publish.
  await db
    .update(publishedChat)
    .set({ forkCount: sql`${publishedChat.forkCount} + 1` })
    .where(eq(publishedChat.publicId, publicId));

  // 7. Slice 6b: tell the story's author someone is continuing it. The fork is
  // private, so this inbox row is the ONLY place it surfaces — Continuations
  // lists published forks only. Forking your own story notifies nobody
  // (`notify` drops a self-action).
  await notifyTargetOwner({
    kind: "forked",
    targetKind: "chat",
    targetId: publicId,
    actorUserId: userId,
  });

  // The URL the client lands on — canonical humane refs (§7.1), the only form
  // the chat page resolves. The chat's alias rides the created shell; the
  // lineage's needs one read (an existing lineage was found by card, a fresh
  // one is returned as a bare id).
  const lineage = existing ?? (await getLineage(userId, lineageId));
  // No `?? lineageId` fallback: a uuid in a chat URL resolves nowhere (§7.1),
  // so a missing lineage is a failure, not a link the user would land a 404 on.
  if (!lineage) return { ok: false, code: "character_unavailable", message: "That character is no longer available." };
  return {
    ok: true,
    chatId: created.id,
    lineageId,
    url: chatUrl(lineage.shortId, created.shortId),
    carriedMessages: messages.length,
  };
}

// ── Provenance (the private chat's "Forked from …" banner) ───────────────────

export interface ForkProvenance {
  publicId: string;
  /** The source story's CURRENT title (it stays editable — decision 20). */
  title: string;
  url: string;
  /** Frozen seq the copy stopped at, and the source's length at fork time. */
  branchSeq: number;
  /** Publisher handle, or null when anonymous / handle-less / deleted / removed. */
  handle: string | null;
  /** The source publication is tombstoned — the link goes to the stub. */
  removed: boolean;
}

/**
 * The banner data for one of the viewer's OWN chats (userId-scoped read — a chat
 * id from another account resolves to null, like every other private read).
 * Returns null for any chat that isn't a fork.
 */
export async function forkProvenanceForChat(
  userId: string,
  chatId: string,
): Promise<ForkProvenance | null> {
  const rows = await db
    .select({
      sourceId: chatTable.forkedFromPublishedChatId,
      branchSeq: chatTable.forkedFromSeq,
      title: publishedChat.title,
      anonymous: publishedChat.anonymous,
      publisherUserId: publishedChat.publisherUserId,
      removedAt: publishedChat.removedAt,
    })
    .from(chatTable)
    // LEFT join: a fork whose source row somehow vanished still renders "forked
    // from a story that's gone" rather than dropping the provenance silently.
    .leftJoin(publishedChat, eq(publishedChat.publicId, chatTable.forkedFromPublishedChatId))
    .where(
      and(
        eq(chatTable.id, chatId),
        eq(chatTable.userId, userId),
        sql`${chatTable.forkedFromPublishedChatId} IS NOT NULL`,
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row?.sourceId) return null;

  const removed = row.title === null || row.removedAt !== null;
  let handle: string | null = null;
  // Anonymity wins BEFORE any user lookup (decision 1) — and a tombstoned source
  // shows no attribution here either; the stub page owns that decision.
  if (!removed && !row.anonymous && row.publisherUserId) {
    const users = await attributionUsers([row.publisherUserId]);
    const u = users.get(row.publisherUserId);
    handle = u && !u.banned ? u.handle : null;
  }
  const title = row.title ?? "a removed story";
  return {
    publicId: row.sourceId,
    title,
    url: publishedChatUrl(row.sourceId, row.title ?? undefined),
    branchSeq: row.branchSeq ?? 0,
    handle,
    removed,
  };
}

// ── Continuations (the source story's shelf) ─────────────────────────────────

export interface Continuation {
  publicId: string;
  title: string;
  url: string;
  /** Where it branched off the parent, and how much was written after. */
  branchSeq: number;
  addedMessages: number;
  publishedAt: number;
  /** Anonymous forks appear WITHOUT a handle — the chain stays intact either way. */
  handle: string | null;
  /** The forker's profile avatar (`/img/[hash]`), from the SAME provenance-
   *  verified read every attribution chip uses. Null for anonymous/deleted. */
  avatarUrl: string | null;
  anonymous: boolean;
}

/**
 * The published forks of one story (wireframe §02 "Continuations").
 *
 * Anonymous forks are deliberately INCLUDED, unlike the profile/persona shelves:
 * those are identity joins (listing an anonymous story there would out its
 * publisher), whereas this is a content chain, and §1.3 requires chains to keep
 * their trail. The row simply carries no handle.
 */
export async function listContinuations(publicId: string, limit = 20): Promise<Continuation[]> {
  if (!isPublicId(publicId)) return [];
  const rows = await db
    .select({
      publicId: publishedChat.publicId,
      title: publishedChat.title,
      forkPointSeq: publishedChat.forkPointSeq,
      messageCount: publishedChat.messageCount,
      publishedAt: publishedChat.publishedAt,
      anonymous: publishedChat.anonymous,
      publisherUserId: publishedChat.publisherUserId,
    })
    .from(publishedChat)
    .where(
      and(
        eq(publishedChat.forkOfPublishedChatId, publicId),
        chatLive(),
      ),
    )
    .orderBy(desc(publishedChat.publishedAt))
    .limit(limit);
  if (rows.length === 0) return [];

  const users = await attributionUsers(
    rows
      .filter((r) => !r.anonymous)
      .map((r) => r.publisherUserId)
      .filter((id): id is string => !!id),
  );
  return rows.map((r) => {
    const branchSeq = r.forkPointSeq ?? 0;
    const u = !r.anonymous && r.publisherUserId ? users.get(r.publisherUserId) : undefined;
    return {
      publicId: r.publicId,
      title: r.title,
      url: publishedChatUrl(r.publicId, r.title),
      branchSeq,
      // How much the forker added on top of what they carried over. Clamped at 0:
      // a fork can be republished with fewer visible messages than it carried
      // (the forker can hide some), and a negative "added" count is nonsense.
      addedMessages: Math.max(0, r.messageCount - branchSeq),
      publishedAt: r.publishedAt,
      handle: u && !u.banned ? u.handle : null,
      avatarUrl: u && !u.banned ? u.avatarUrl : null,
      anonymous: r.anonymous,
    };
  });
}
