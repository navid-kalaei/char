/**
 * "Does this public target exist, and is it still live?" — the ONE resolver the
 * polymorphic social tables (reactions, reports; comments and favorites later)
 * ask before writing a row (community architecture §4).
 *
 * Without it, any signed-in user could POST a reaction or a report against an
 * arbitrary string and grow rows that point at nothing — junk in the slice-7
 * moderation queue and phantom counts in the ranking currency.
 *
 * The switch is exhaustive over `CommunityTargetKind` and ends in
 * `assertNever`, so the day slice 4 adds published chats, THIS FILE is a
 * compile error until the new kind is resolved — a kind can never silently fall
 * through to "accepted" or "rejected".
 */

import { and, eq, isNull, or, sql } from "drizzle-orm";
import {
  db,
  comment,
  publishedImage,
  publishedPersona,
  publishedChat,
  publishedChatMessage,
} from "@/db/index";
import { user } from "@/db/schema/auth";
import { getPublishedCharacterRow } from "@/lib/characters/published-catalog";
import { liveOnly as chatLive } from "@/lib/community/published-chats";
import { liveOnly as personaLive } from "@/lib/community/published-personas";
import { isPublicId } from "@/lib/community/public-id";
import { publishedImageExists } from "@/lib/community/published-images";
import { parseChatMessageTargetId, type CommunityTargetKind } from "@/lib/community/types";
import { assertNever } from "@/lib/utils";

/**
 * True when `id` names a target that is publicly visible right now. A
 * tombstoned (removed_at) persona is NOT a valid target: its content is gone,
 * so there is nothing left to react to or report.
 *
 * Kinds whose tables don't exist yet return false — a reaction/report against
 * them is the same 404 as an unknown id, which is exactly what a client of a
 * not-yet-shipped surface should get.
 */
export async function publicTargetExists(
  kind: CommunityTargetKind,
  id: string,
): Promise<boolean> {
  switch (kind) {
    case "persona": {
      if (!isPublicId(id)) return false;
      const rows = await db
        .select({ one: sql`1` })
        .from(publishedPersona)
        .where(and(eq(publishedPersona.publicId, id), personaLive()))
        .limit(1);
      return rows.length > 0;
    }
    case "bio": {
      // §2/§4: a bio is UGC hanging off the profile, so its target id is the
      // USER id. Reportable only while it exists and is publicly visible — a
      // banned user's profile 404s (§5), and an empty bio is nothing to report.
      const rows = await db
        .select({ one: sql`1` })
        .from(user)
        .where(
          and(
            eq(user.id, id),
            sql`${user.banned} IS NOT TRUE`,
            // drizzle's `or()`, NOT a raw `sql\`a OR b\`` chunk: `and()` splices
            // raw fragments in UNPARENTHESIZED, so a bare OR re-associates the
            // whole WHERE into `(id AND banned AND bio<>'') OR bio_link<>''` —
            // which matched ANY user with a link and made every bio look
            // reportable. Caught by executing it, not by tsc (rule 15).
            or(sql`coalesce(${user.bio}, '') <> ''`, sql`coalesce(${user.bioLink}, '') <> ''`),
          ),
        )
        .limit(1);
      return rows.length > 0;
    }
    case "chat": {
      if (!isPublicId(id)) return false;
      const rows = await db
        .select({ one: sql`1` })
        .from(publishedChat)
        .where(and(eq(publishedChat.publicId, id), chatLive()))
        .limit(1);
      return rows.length > 0;
    }
    case "chat_message": {
      // §4 composite id `publishedChatId:seq`. The PARENT must be live — a
      // tombstoned chat's messages are gone, so there is nothing left to react
      // to or report (message rows survive physically, like all tombstoned
      // content, but stop being valid targets).
      const parsed = parseChatMessageTargetId(id);
      if (!parsed || !isPublicId(parsed.publishedChatId)) return false;
      const rows = await db
        .select({ one: sql`1` })
        .from(publishedChatMessage)
        .innerJoin(publishedChat, eq(publishedChat.publicId, publishedChatMessage.publishedChatId))
        .where(
          and(
            eq(publishedChatMessage.publishedChatId, parsed.publishedChatId),
            eq(publishedChatMessage.seq, parsed.seq),
            chatLive(),
          ),
        )
        .limit(1);
      return rows.length > 0;
    }
    case "comment": {
      // A comment is reportable while it is LIVE and its own target still is —
      // a comment on a tombstoned story is as unreachable as the story, so
      // there is nothing left to report. The recursion is exactly one level
      // deep (COMMENT_TARGET_KINDS excludes `comment`, so a comment's target is
      // never another comment) — bounded by the union, not by a depth counter.
      const rows = await db
        .select({ targetKind: comment.targetKind, targetId: comment.targetId })
        .from(comment)
        .where(and(eq(comment.id, id), isNull(comment.removedAt)))
        .limit(1);
      const row = rows[0];
      if (!row) return false;
      const kind = row.targetKind as CommunityTargetKind;
      if (kind === "comment") return false; // unrepresentable by the union; belt-and-braces
      return publicTargetExists(kind, row.targetId);
    }
    case "character": {
      // Slice 5a. The target id is the CATALOG public id, and "live" carries
      // both halves of §3.1's predicate — an admin-archived row is as
      // unreactable as a tombstoned one. Note this is deliberately NOT keyed to
      // a version: reactions/comments belong to the character, so an old-version
      // view is a lens on the same target (the persona page's rule, §3.4).
      const row = await getPublishedCharacterRow(id);
      return row !== null && row.removedKind === null && !row.archived;
    }
    case "image": {
      // Slice 5c. The target id is the PUBLICATION's id, not the private
      // generated image's — a private image is nobody's to react to or report.
      // A creator-HIDDEN image is still a valid target: a hide removes it from
      // one character page, not from the platform (decision 19), so the
      // reactions and comments it already carries stay reachable at its URL.
      if (!isPublicId(id)) return false;
      return publishedImageExists(id);
    }
    default:
      return assertNever(kind);
  }
}

/**
 * "Whose thing is this?" — the ONE owner resolver, and the second half of this
 * module's job (slice 6b). Every notification needs a RECIPIENT, and resolving
 * that per call site would mean six hand-written joins that each get to be
 * subtly wrong about anonymity or deleted accounts.
 *
 * Exhaustive over the same union, ending in `assertNever`, for the same reason
 * `publicTargetExists` is: a new kind must be a compile error here, never a
 * silently un-notified surface.
 *
 * Returns null when the target is gone, or its owner's account is (attribution
 * columns are nullable by design — §1.3). Liveness is NOT re-checked: callers
 * reach this after `publicTargetExists`, and a `content_removed` notification
 * has to address the owner of something that just stopped being live.
 *
 * Note anonymity does not apply here: the recipient is the person who published
 * the thing, and telling them about their own story is not a disclosure. What
 * anonymity governs is the ACTOR half — see `notify()`.
 */
export async function targetOwner(
  kind: CommunityTargetKind,
  id: string,
): Promise<string | null> {
  switch (kind) {
    case "character": {
      const row = await getPublishedCharacterRow(id);
      return row?.sourceUserId ?? null;
    }
    case "persona": {
      const rows = await db
        .select({ userId: publishedPersona.sourceUserId })
        .from(publishedPersona)
        .where(eq(publishedPersona.publicId, id))
        .limit(1);
      return rows[0]?.userId ?? null;
    }
    case "chat": {
      const rows = await db
        .select({ userId: publishedChat.publisherUserId })
        .from(publishedChat)
        .where(eq(publishedChat.publicId, id))
        .limit(1);
      return rows[0]?.userId ?? null;
    }
    case "chat_message": {
      // A message has no owner of its own — the STORY's publisher owns it.
      const parsed = parseChatMessageTargetId(id);
      if (!parsed) return null;
      return targetOwner("chat", parsed.publishedChatId);
    }
    case "image": {
      const rows = await db
        .select({ userId: publishedImage.publisherUserId })
        .from(publishedImage)
        .where(eq(publishedImage.publicId, id))
        .limit(1);
      return rows[0]?.userId ?? null;
    }
    case "comment": {
      const rows = await db
        .select({ userId: comment.userId })
        .from(comment)
        .where(eq(comment.id, id))
        .limit(1);
      return rows[0]?.userId ?? null;
    }
    case "bio":
      // §4: a bio's target id IS the user id, so the owner is the id itself.
      return id;
    default:
      return assertNever(kind);
  }
}
