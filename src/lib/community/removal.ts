/**
 * Removal cascades (community architecture §5, Epic J3 — slice 7a).
 *
 * The §5 matrix lives HERE and nowhere else. Every removal kind executes
 * through this module:
 *
 *  | removed target        | cascades (removed together)      | scrubbed     | auto-flagged        |
 *  | image                 | its comments + reactions*        | —            | —                   |
 *  | chat                  | highlights (vanish by query)     | —            | published forks     |
 *  | character             | published images + featuring chats | —          | published remixes   |
 *  | persona (scrub)       | —                                | chip → "User" | —                  |
 *  | persona (cascade)     | featuring published chats        | chip → "User" | —                  |
 *  | account deletion      | tombstone ALL published content  | attribution flattens | —          |
 *  | ban                   | = account treatment + lock       | same         | —                   |
 *
 *  *Reactions/comments/favorites on a tombstoned target are RETAINED rows that
 *  become unreachable (every read filters `removed_at`, `publicTargetExists`
 *  refuses the target) — nothing deletes them.
 *
 * The J3 principle (design brief): cascade what CONTAINS the violation, scrub
 * what merely DISPLAYS it, flag what DERIVED from it. Flagging, the audit row
 * and the author's `content_removed` notification are MODERATION concepts:
 * author deletes and account deletions run the same cascade executors (so the
 * matrix can't fork) but write no `moderation_action` row, flag nothing (an
 * author deleting their story says nothing about its forks), and notify nobody.
 *
 * Posture: tombstones first, best-effort everything after. A cascade must
 * complete even when the CDN purge, a report insert or the notification fails —
 * each of those reports its own failure and never throws back into the cascade.
 */

import { randomUUID } from "node:crypto";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { revalidateTag } from "next/cache";
import {
  characterRemix,
  comment,
  contentReport,
  db,
  moderationAction,
  privacyPass,
  publishedCharacter,
  publishedChat,
  publishedImage,
  publishedPersona,
} from "@/db/index";
import { session, user } from "@/db/schema/auth";
import {
  liveOnly as liveCharacter,
  tombstoneUserCharacters,
} from "@/lib/characters/published-catalog";
import { PUBLIC_LIBRARY_TAG } from "@/lib/characters/public-library-tag";
import { tombstoneUserComments } from "@/lib/community/comments";
import {
  liveOnly as liveChat,
} from "@/lib/community/published-chats";
import { notify } from "@/lib/community/notifications";
import {
  liveOnly as liveImage,
  purgeRemovedImages,
  tombstoneImagesForCharacter,
  tombstoneUserImages,
} from "@/lib/community/published-images";
import { tombstoneUserChats } from "@/lib/community/published-chats";
import {
  liveOnly as livePersona,
  tombstoneUserPersonas,
} from "@/lib/community/published-personas";
import { createReport } from "@/lib/community/reports";
import type { CascadeAudit } from "@/lib/community/validators";
import {
  parseChatMessageTargetId,
  type CommunityTargetKind,
  type PersonaRemovalDepth,
  type RemovalKind,
  type ReportReason,
} from "@/lib/community/types";
import { nowMs } from "@/lib/now";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";
import { preserveSessionsIfHeld } from "@/lib/community/legal-hold";

export type { CascadeAudit };

/** The §5 marker on auto-flagged derived content — the design brief's exact
 *  words, so the queue (7b) and a grep both find it. */
export const AUTO_FLAG_NOTE = "parent removed";

const emptyCascade = (): CascadeAudit => ({
  removed: [],
  scrubbed: [],
  flagged: [],
  purgedUrls: [],
  resolvedReports: [],
});

function merge(into: CascadeAudit, from: CascadeAudit): CascadeAudit {
  into.removed.push(...from.removed);
  into.scrubbed.push(...from.scrubbed);
  into.flagged.push(...from.flagged);
  into.purgedUrls.push(...from.purgedUrls);
  into.resolvedReports.push(...from.resolvedReports);
  return into;
}

/**
 * Close every OPEN report on the given targets (J2: an action records "which
 * reports it resolved"). One UPDATE per kind present. A removed CHAT also
 * closes its per-message reports (`chat_message` ids are `chatId:seq`) — the
 * `split_part` match can't use the target index, which is fine: content_report
 * is human-scale by construction (every report is a rate-limited human action),
 * and this runs on a rare admin action, not a read path.
 */
async function resolveOpenReports(
  adminUserId: string,
  resolution: "removed" | "dismissed",
  targets: readonly { kind: CommunityTargetKind; id: string }[],
): Promise<string[]> {
  const byKind = new Map<CommunityTargetKind, Set<string>>();
  for (const t of targets) {
    let ids = byKind.get(t.kind);
    if (!ids) byKind.set(t.kind, (ids = new Set()));
    ids.add(t.id);
  }
  const set = { resolvedAt: nowMs(), resolvedBy: adminUserId, resolution };
  const resolved: string[] = [];
  for (const [kind, ids] of byKind) {
    const rows = await db
      .update(contentReport)
      .set(set)
      .where(
        and(
          eq(contentReport.targetKind, kind),
          isNull(contentReport.resolvedAt),
          sql`${contentReport.targetId} = ANY(${sql.param([...ids])}::text[])`,
        ),
      )
      .returning({ id: contentReport.id });
    resolved.push(...rows.map((r) => r.id));
  }
  const chatIds = [...(byKind.get("chat") ?? [])];
  if (chatIds.length > 0) {
    const rows = await db
      .update(contentReport)
      .set(set)
      .where(
        and(
          eq(contentReport.targetKind, "chat_message"),
          isNull(contentReport.resolvedAt),
          sql`split_part(${contentReport.targetId}, ':', 1) = ANY(${sql.param(chatIds)}::text[])`,
        ),
      )
      .returning({ id: contentReport.id });
    resolved.push(...rows.map((r) => r.id));
  }
  return resolved;
}

/**
 * Auto-flag one derived item into the moderation queue (`content_report`,
 * reason `other`, note "parent removed"). Through `createReport` — the ONE
 * report write path — so the queue's grouping and any future report side
 * effects can't be skipped. Best-effort: a lost flag is alert-worthy, never a
 * reason to abort the tombstones around it.
 */
async function autoFlag(
  adminUserId: string,
  targetKind: "chat" | "character",
  targetId: string,
  cascade: CascadeAudit,
): Promise<void> {
  try {
    const res = await createReport(adminUserId, {
      targetKind,
      targetId,
      reason: "other",
      note: AUTO_FLAG_NOTE,
    });
    if (res.ok) cascade.flagged.push({ kind: targetKind, id: targetId });
    else throw new Error(`auto-flag refused: ${res.code}`);
  } catch (err) {
    reportError("community.removal.auto-flag", err, { targetKind, targetId });
  }
}

// ── Per-type cascade executors (the matrix rows) ─────────────────────────────

/**
 * Image row: tombstone the publication + purge its `/img/[hash]` URL from the
 * CDN (§5 — a takedown must not survive in edge caches; the bytes drop from R2
 * iff nothing live still references them). Comments and reactions are retained
 * rows that stop resolving. Returns null when the row isn't live.
 */
async function cascadeImage(publicId: string, kind: RemovalKind): Promise<
  { cascade: CascadeAudit; ownerUserId: string } | null
> {
  const rows = await db
    .update(publishedImage)
    .set({ removedAt: nowMs(), removedKind: kind })
    .where(and(eq(publishedImage.publicId, publicId), liveImage()))
    .returning({ hash: publishedImage.hash, ownerUserId: publishedImage.publisherUserId });
  const row = rows[0];
  if (!row) return null;
  const cascade = emptyCascade();
  cascade.removed.push({ kind: "image", id: publicId });
  cascade.purgedUrls.push(...(await purgeRemovedImages([row.hash])));
  return { cascade, ownerUserId: row.ownerUserId };
}

/**
 * Chat row: tombstone the publication. Its message highlights are derived and
 * vanish by query (highlights.ts filters `removed_at` — no cascade to write);
 * published forks are the moderation door's auto-flag, private forks untouched.
 */
async function cascadeChat(publicId: string, kind: RemovalKind): Promise<
  { cascade: CascadeAudit; ownerUserId: string | null; forkIds: string[] } | null
> {
  const rows = await db
    .update(publishedChat)
    .set({ removedAt: nowMs(), removedKind: kind })
    .where(and(eq(publishedChat.publicId, publicId), liveChat()))
    .returning({ ownerUserId: publishedChat.publisherUserId });
  const row = rows[0];
  if (!row) return null;
  const cascade = emptyCascade();
  cascade.removed.push({ kind: "chat", id: publicId });
  // LIVE published forks only (`published_chat_fork_idx`) — already-removed
  // ones need no second look, and private forks are structurally out of reach
  // (they live in the private `chat` table this module never touches).
  const forks = await db
    .select({ publicId: publishedChat.publicId })
    .from(publishedChat)
    .where(
      and(eq(publishedChat.forkOfPublishedChatId, publicId), liveChat()),
    );
  return { cascade, ownerUserId: row.ownerUserId, forkIds: forks.map((f) => f.publicId) };
}

/**
 * The character cascade BELOW an already-tombstoned catalog row (§5: "its
 * published images + featuring published chats"): shared verbatim by the
 * moderation door, the author's `deleteCharacterCard`, and the account sweep —
 * which is the point: the matrix executes identically whoever pulls the lever.
 * Cascaded rows inherit the root's removal kind (the union has no fourth
 * "collateral" variant, and the stub copy per kind is the honest reading).
 *
 * Also busts the Discover cache — the catalog just changed for every visitor.
 */
export async function cascadeRemovedCharacter(
  publicId: string,
  kind: RemovalKind,
): Promise<CascadeAudit> {
  const cascade = emptyCascade();
  const images = await tombstoneImagesForCharacter(publicId, kind);
  cascade.removed.push(...images.publicIds.map((id) => ({ kind: "image" as const, id })));
  cascade.purgedUrls.push(...images.purgedUrls);
  const chats = await db
    .update(publishedChat)
    .set({ removedAt: nowMs(), removedKind: kind })
    .where(
      and(eq(publishedChat.characterPublicId, publicId), liveChat()),
    )
    .returning({ publicId: publishedChat.publicId });
  cascade.removed.push(...chats.map((c) => ({ kind: "chat" as const, id: c.publicId })));
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return cascade;
}

/** Live published remixes of one character — the auto-flag set (J3: "public
 *  remixes are auto-flagged, not auto-removed"). Raw rows, not resolved cards:
 *  a remix whose card no longer parses still carries the possible violation. */
async function liveRemixIds(publicId: string): Promise<string[]> {
  const rows = await db
    .select({ publicId: publishedCharacter.publicId })
    .from(characterRemix)
    .innerJoin(
      publishedCharacter,
      eq(publishedCharacter.sourceLineageId, characterRemix.lineageId),
    )
    .where(and(eq(characterRemix.sourcePublicId, publicId), liveCharacter()));
  return rows.map((r) => r.publicId);
}

/**
 * Persona row, at the admin-chosen depth (§5 / design brief J3). The "scrub" is
 * the tombstone kind itself: every read keys the flatten off
 * `removed_kind = 'moderation'` — the chip renders neutral "User"
 * (`/s/[id]`), the version avatar route 404s (`readPublishedPersonaAvatar`),
 * and the page renders the moderation stub. Nothing rewrites the version rows.
 */
async function cascadePersona(
  publicId: string,
  kind: RemovalKind,
  depth: PersonaRemovalDepth,
): Promise<{ cascade: CascadeAudit; ownerUserId: string | null } | null> {
  const rows = await db
    .update(publishedPersona)
    .set({ removedAt: nowMs(), removedKind: kind })
    .where(and(eq(publishedPersona.publicId, publicId), livePersona()))
    .returning({ ownerUserId: publishedPersona.sourceUserId });
  const row = rows[0];
  if (!row) return null;
  const cascade = emptyCascade();
  cascade.removed.push({ kind: "persona", id: publicId });
  cascade.scrubbed.push({ kind: "persona", id: publicId });
  if (depth === "cascade") {
    // The violating NAME is woven through featuring transcripts — they go too.
    // Anonymous ones included: the filter on the shelves is presentation; the
    // pin (`persona_public_id`) is what this query keys on.
    const chats = await db
      .update(publishedChat)
      .set({ removedAt: nowMs(), removedKind: kind })
      .where(
        and(eq(publishedChat.personaPublicId, publicId), liveChat()),
      )
      .returning({ publicId: publishedChat.publicId });
    cascade.removed.push(...chats.map((c) => ({ kind: "chat" as const, id: c.publicId })));
  }
  return { cascade, ownerUserId: row.ownerUserId };
}

// ── The moderation door (slice 7b's queue calls this) ────────────────────────

export type ModerationRemoveInput = {
  adminUserId: string;
  /** The closed reason category — recorded on the audit row AND carried by the
   *  author's `content_removed` notification (§5). */
  reason: ReportReason;
} & (
  | {
      /** `chat_message` resolves to its STORY: a single frozen message can't be
       *  tombstoned (the transcript is immutable, message rows carry no
       *  removed_at), so removing one means removing the publication that
       *  serves it — the audit row keeps the message-level target. `bio` is a
       *  SCRUB (the columns are cleared — a bio has no tombstone shape and the
       *  violating text must not be retained on the live profile row). */
      targetKind: "image" | "chat" | "character" | "comment" | "bio" | "chat_message";
      targetId: string;
    }
  | { targetKind: "persona"; targetId: string; depth: PersonaRemovalDepth }
);

export type ModerationRemoveResult =
  | { ok: true; cascade: CascadeAudit }
  | { ok: false; code: "not_found" | "already_removed" };

/**
 * Remove one piece of content as MODERATION: execute its §5 matrix row, write
 * the ONE `moderation_action` audit row carrying the full cascade, auto-flag
 * derived content, and send the author their `content_removed` notification
 * (through 6b's `notify`, which never throws — a cascade cannot fail because
 * its notification did).
 */
export async function moderationRemove(
  input: ModerationRemoveInput,
): Promise<ModerationRemoveResult> {
  let cascade: CascadeAudit;
  let ownerUserId: string | null;

  switch (input.targetKind) {
    case "image": {
      const r = await cascadeImage(input.targetId, "moderation");
      if (!r) return removedOrMissing("image", input.targetId);
      ({ cascade, ownerUserId } = r);
      break;
    }
    case "chat": {
      const r = await cascadeChat(input.targetId, "moderation");
      if (!r) return removedOrMissing("chat", input.targetId);
      ({ cascade, ownerUserId } = r);
      for (const forkId of r.forkIds) {
        await autoFlag(input.adminUserId, "chat", forkId, cascade);
      }
      break;
    }
    case "character": {
      const rows = await db
        .update(publishedCharacter)
        .set({ removedAt: nowMs(), removedKind: "moderation" satisfies RemovalKind })
        .where(
          and(
            eq(publishedCharacter.publicId, input.targetId),
            isNull(publishedCharacter.removedAt),
          ),
        )
        .returning({ ownerUserId: publishedCharacter.sourceUserId });
      const row = rows[0];
      if (!row) return removedOrMissing("character", input.targetId);
      ownerUserId = row.ownerUserId;
      cascade = emptyCascade();
      cascade.removed.push({ kind: "character", id: input.targetId });
      merge(cascade, await cascadeRemovedCharacter(input.targetId, "moderation"));
      for (const remixId of await liveRemixIds(input.targetId)) {
        await autoFlag(input.adminUserId, "character", remixId, cascade);
      }
      break;
    }
    case "persona": {
      const r = await cascadePersona(input.targetId, "moderation", input.depth);
      if (!r) return removedOrMissing("persona", input.targetId);
      ({ cascade, ownerUserId } = r);
      break;
    }
    case "comment": {
      // No matrix cascade: a comment contains only itself. The tombstone keeps
      // its slot (replies stay anchored, the removal stays visible) and the
      // read layer already projects the body out.
      const rows = await db
        .update(comment)
        .set({ removedAt: nowMs(), removedKind: "moderation" satisfies RemovalKind })
        .where(and(eq(comment.shortId, input.targetId), isNull(comment.removedAt)))
        .returning({ ownerUserId: comment.userId });
      const row = rows[0];
      if (!row) return removedOrMissing("comment", input.targetId);
      ownerUserId = row.ownerUserId;
      cascade = emptyCascade();
      cascade.removed.push({ kind: "comment", id: input.targetId });
      break;
    }
    case "bio": {
      // §4: a bio's target id IS the user id. There is no tombstone shape —
      // the profile row stays live, so a "removal" clears the columns (keeping
      // violating text on a served row would be retention, not moderation).
      const rows = await db
        .update(user)
        .set({ bio: null, bioLink: null })
        .where(
          and(
            eq(user.id, input.targetId),
            // drizzle's or(), never a raw `sql\`a OR b\`` inside and() — an
            // unparenthesized OR re-associates the whole WHERE (targets.ts).
            or(sql`coalesce(${user.bio}, '') <> ''`, sql`coalesce(${user.bioLink}, '') <> ''`),
          ),
        )
        .returning({ id: user.id });
      if (rows.length === 0) return removedOrMissing("bio", input.targetId);
      ownerUserId = input.targetId;
      cascade = emptyCascade();
      cascade.scrubbed.push({ kind: "bio", id: input.targetId });
      break;
    }
    case "chat_message": {
      // Resolves to the STORY (see the input type). The message-level target
      // survives on the audit row and the notification, so the author is told
      // which message did it.
      const parsed = parseChatMessageTargetId(input.targetId);
      if (!parsed) return { ok: false, code: "not_found" };
      const r = await cascadeChat(parsed.publishedChatId, "moderation");
      if (!r) return removedOrMissing("chat", parsed.publishedChatId);
      ({ cascade, ownerUserId } = r);
      for (const forkId of r.forkIds) {
        await autoFlag(input.adminUserId, "chat", forkId, cascade);
      }
      break;
    }
    default:
      return assertNever(input);
  }

  // J2: the action records which reports it closed. Scrubbed targets included
  // (a moderation-removed persona's or bio's reports are as answered as a
  // tombstoned image's); resolution runs over the WHOLE cascade, so a report
  // against a cascaded child doesn't sit in the queue pointing at a stub.
  cascade.resolvedReports = await resolveOpenReports(input.adminUserId, "removed", [
    ...cascade.removed,
    ...cascade.scrubbed,
    ...(input.targetKind === "chat_message"
      ? [{ kind: "chat_message" as const, id: input.targetId }]
      : []),
  ]);

  await db.insert(moderationAction).values({
    id: randomUUID(),
    adminUserId: input.adminUserId,
    action: "remove",
    targetKind: input.targetKind,
    targetId: input.targetId,
    reason: input.reason,
    cascade,
    at: nowMs(),
  });

  if (ownerUserId) {
    await notify({
      userId: ownerUserId,
      kind: "content_removed",
      targetKind: input.targetKind,
      targetId: input.targetId,
      actorUserId: input.adminUserId,
      reason: input.reason,
    });
  }
  return { ok: true, cascade };
}

/**
 * Dismiss (J2): the admin looked and decided the content stands. Touches no
 * content — it closes every OPEN report on the target and writes the audit row
 * (an empty cascade, plus the resolved report ids). Deliberately no liveness
 * check: dismissing reports against an already-author-deleted target is J2's
 * auto-resolve state, and it must work exactly like any other dismiss.
 */
export async function moderationDismiss(input: {
  adminUserId: string;
  targetKind: CommunityTargetKind;
  targetId: string;
  /** The queue passes the grouped item's top reason — audit context only. */
  reason: ReportReason;
}): Promise<{ ok: true; resolvedReports: string[] }> {
  const cascade = emptyCascade();
  cascade.resolvedReports = await resolveOpenReports(input.adminUserId, "dismissed", [
    { kind: input.targetKind, id: input.targetId },
  ]);
  await db.insert(moderationAction).values({
    id: randomUUID(),
    adminUserId: input.adminUserId,
    action: "dismiss",
    targetKind: input.targetKind,
    targetId: input.targetId,
    reason: input.reason,
    cascade,
    at: nowMs(),
  });
  return { ok: true, resolvedReports: cascade.resolvedReports };
}

/** Distinguish "never existed" from "already tombstoned" — 7b auto-resolves the
 *  latter with a note (§J2's already-deleted-by-author state). For `bio`,
 *  "already_removed" means the user exists but has nothing left to scrub. */
async function removedOrMissing(
  kind: Extract<CommunityTargetKind, "image" | "chat" | "character" | "persona" | "comment" | "bio">,
  id: string,
): Promise<ModerationRemoveResult> {
  const probe = {
    image: [publishedImage, publishedImage.publicId],
    chat: [publishedChat, publishedChat.publicId],
    character: [publishedCharacter, publishedCharacter.publicId],
    persona: [publishedPersona, publishedPersona.publicId],
    // A comment is addressed by its humane short ref everywhere a client can
    // name one (§10 A2), so the existence probe must key on the same column.
    comment: [comment, comment.shortId],
    bio: [user, user.id],
  } as const;
  const [table, idCol] = probe[kind];
  const rows = await db.select({ one: sql`1` }).from(table).where(eq(idCol, id)).limit(1);
  return { ok: false, code: rows.length > 0 ? "already_removed" : "not_found" };
}

// ── Account treatment: deletion sweep + ban ──────────────────────────────────

/**
 * §5 "account deletion → tombstone ALL the user's published content", as ONE
 * sweep shared by `retireDeletedUser` (the Better-Auth afterDelete hook) and
 * `banUser`. Characters run first so their §5 cascade (published images +
 * featuring chats — other users' included) executes before the flat per-type
 * sweeps mop up what's left; every step is individually best-effort, because a
 * failing CDN call must not leave the persona pages live.
 *
 * Attribution "scrubbing" here is read-time by construction: the auth row is
 * gone (or banned), so `attributionUsers` flattens every chip to the deleted
 * variant — no column is rewritten (the §3.3 delta records why
 * `publisher_user_id` stays).
 */
export async function tombstoneAllUserContent(userId: string): Promise<CascadeAudit> {
  const cascade = emptyCascade();
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      // Orphaned public content after a deletion/ban is a privacy/ToS gap the
      // user can no longer fix themselves — alert, don't just log.
      reportError("community.removal.sweep", err, { userId, step: name });
    }
  };

  await step("characters", async () => {
    const ids = await tombstoneUserCharacters(userId);
    for (const id of ids) {
      cascade.removed.push({ kind: "character", id });
      merge(cascade, await cascadeRemovedCharacter(id, "account"));
    }
  });
  await step("chats", async () => {
    const ids = await tombstoneUserChats(userId);
    cascade.removed.push(...ids.map((id) => ({ kind: "chat" as const, id })));
  });
  await step("personas", async () => {
    const ids = await tombstoneUserPersonas(userId);
    cascade.removed.push(...ids.map((id) => ({ kind: "persona" as const, id })));
  });
  await step("images", async () => {
    const images = await tombstoneUserImages(userId);
    cascade.removed.push(...images.publicIds.map((id) => ({ kind: "image" as const, id })));
    cascade.purgedUrls.push(...images.purgedUrls);
  });
  await step("comments", async () => {
    const ids = await tombstoneUserComments(userId);
    cascade.removed.push(...ids.map((id) => ({ kind: "comment" as const, id })));
  });
  return cascade;
}

export type BanUserResult =
  | { ok: true; cascade: CascadeAudit }
  | { ok: false; code: "not_found" | "already_banned" };

/**
 * Ban (§5 / J2): the account-deletion tombstone treatment plus the lock. The
 * lock comes FIRST — a half-swept ban must still be a locked account:
 *  • `user.banned` — sign-in refused (Better Auth admin plugin), profile 404s,
 *    attribution flattens (every read already keys off it);
 *  • sessions deleted — an open browser tab is signed out on its next request.
 * Content sweeps as `account`, per the §5 decision (3c): only a violating ITEM
 * is `moderation`, and that removal is its own `moderationRemove` call — 7b
 * composes the two.
 *
 * No notification: the recipient can no longer open an inbox (§5's account row
 * carries none either).
 */
export async function banUser(input: {
  adminUserId: string;
  userId: string;
  reason: ReportReason;
}): Promise<BanUserResult> {
  // `banned` is NULL for anyone the admin plugin never touched and false for an
  // explicitly-unbanned account — `IS NOT TRUE` locks both in one statement.
  const locked = await db
    .update(user)
    .set({ banned: true, banReason: input.reason })
    .where(and(eq(user.id, input.userId), sql`${user.banned} IS NOT TRUE`))
    .returning({ id: user.id });
  if (locked.length === 0) {
    const rows = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, input.userId))
      .limit(1);
    return { ok: false, code: rows.length > 0 ? "already_banned" : "not_found" };
  }
  // L1: the sessions are the only IP records there are — under a hold, copy
  // them into the hold before the sign-out deletes them.
  await preserveSessionsIfHeld(input.userId, `ban:${input.adminUserId}`);
  await db.delete(session).where(eq(session.userId, input.userId));
  // A banned account is never auto-charged for a Privacy Pass (the sweep's
  // banned guard is the second belt; an unban leaves renewal for the user).
  await db.update(privacyPass).set({ autoRenew: false, updatedAt: nowMs() }).where(eq(privacyPass.userId, input.userId));

  const cascade = await tombstoneAllUserContent(input.userId);
  // A ban answers every open report on the account's content — including its
  // bio (the profile 404s now, so a bio report has nothing left to act on).
  cascade.resolvedReports = await resolveOpenReports(input.adminUserId, "removed", [
    ...cascade.removed,
    { kind: "bio", id: input.userId },
  ]);

  await db.insert(moderationAction).values({
    id: randomUUID(),
    adminUserId: input.adminUserId,
    action: "ban",
    targetKind: "account",
    targetId: input.userId,
    reason: input.reason,
    cascade,
    at: nowMs(),
  });
  return { ok: true, cascade };
}
