/**
 * The notification inbox (community architecture §4, Epic E — slice 6b).
 *
 * Slices 3–5 shipped every action that *deserves* a notification (react,
 * comment, fork, publish-a-fork, remix, publish-a-remix, publish a new version)
 * and deliberately wrote none, because the table didn't exist. This module is
 * the table's whole surface: the ONE write helper every one of those actions
 * now calls, and the reads behind `/inbox` and the bell.
 *
 * Three invariants:
 *
 *  1. **Aggregation is the index, not the code.** `notification_open_idx` is
 *     unique on (user, kind, target) *partial on `read_at IS NULL`*, so a
 *     repeat event can only ever bump `count`/`last_actor_at` on the one open
 *     row. Reading closes the row; the next event opens a fresh one. No write
 *     path has to remember the rule, and two concurrent events cannot both
 *     decide they are the first.
 *  2. **Notifying is never load-bearing.** `notify()` catches everything: a
 *     comment must not fail because its notification did. Failures land in
 *     GlitchTip instead.
 *  3. **You are never notified about yourself**, and an ANONYMOUS actor is
 *     never named (the recipient still gets the event — "someone forked your
 *     story" — but anonymity is anonymity: ToS §5 promises the public can't see
 *     who, and the story's author is the public).
 *
 * Reads are `user_id`-scoped like any private table (fragility rule 6).
 */

import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  db,
  notification,
  publishedChat,
  publishedImage,
  publishedPersona,
  publishedPersonaVersion,
  publishedCharacter,
  characterCard,
  characterLineage,
} from "@/db/index";
import { chatUrl } from "@/lib/app-urls";
import { characterAvatarUrl } from "@/lib/api-urls";
import { publishedCardColumns, toPublishedCards } from "@/lib/characters/published-cards";
import { imageTilePath } from "@/lib/images/urls";
import { attributionUsers } from "@/lib/community/profiles";
import { targetOwner } from "@/lib/community/targets";
import {
  NOTIFICATION_KIND_LABELS,
  REPORT_REASON_LABELS,
  REPORT_REASONS,
  TARGET_KIND_LABELS,
  parseChatMessageTargetId,
  type CommunityTargetKind,
  type NotificationKind,
  type ReportReason,
} from "@/lib/community/types";
import {
  publishedImageUrl,
  characterUrl,
  personaUrl,
  publishedChatUrl,
} from "@/lib/community/urls";
import { nowMs } from "@/lib/now";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";
import { publicAvatarApi } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";

// ── Write ────────────────────────────────────────────────────────────────────

export interface NotifyInput {
  /** The RECIPIENT (never the actor). */
  userId: string;
  kind: NotificationKind;
  targetKind: CommunityTargetKind;
  /** The target's PUBLIC id — what the inbox entry links to. */
  targetId: string;
  /**
   * Who did it. **Always pass it, even when it must not be stored** — this is
   * what suppresses self-notifications, and a caller that omits it makes
   * reacting to your own image notify you. Whether it is STORED is decided
   * below, not by the caller.
   */
  actorUserId?: string | null;
  /**
   * The actor is publishing anonymously (§11 / ToS §5). They still suppress
   * their own notification, but their id is not written: the recipient sees
   * "Someone published a fork of your story".
   */
  anonymousActor?: boolean;
  /**
   * §5's "reason category", carried only by `content_removed` (slice 7a — the
   * removal cascade passes its `moderation_action` reason). Stored in the
   * `reason` column; every other kind leaves it null.
   */
  reason?: ReportReason;
}

/**
 * Write one notification, folding into the recipient's open row for the same
 * (kind, target) if there is one.
 *
 * Never throws and never returns a failure: every caller is a user action that
 * has already succeeded by the time it gets here.
 */
export async function notify(input: NotifyInput): Promise<void> {
  const actor = input.actorUserId ?? null;
  // Invariant 3. Reacting to your own image, forking your own story (which 4b
  // explicitly allows) and republishing your own character are all legitimate —
  // they just aren't news.
  if (actor && actor === input.userId) return;
  // Decision 17 lives HERE, not in the call sites: a reaction stores no actor
  // id, whatever the caller passes. Same for an anonymous publisher, and for
  // `content_removed` (slice 7a passes the acting ADMIN for self-suppression;
  // naming them in a user's inbox would disclose who moderates). Making it
  // structural is what keeps "counts only, never who" true after the fourth
  // surface mounts a ReactionBar.
  const stored =
    input.kind === "reacted" || input.kind === "content_removed" || input.anonymousActor
      ? null
      : actor;
  try {
    const now = nowMs();
    await db
      .insert(notification)
      .values({
        id: randomUUID(),
        userId: input.userId,
        kind: input.kind,
        targetKind: input.targetKind,
        targetId: input.targetId,
        count: 1,
        lastActorUserId: stored,
        lastActorAt: now,
        createdAt: now,
        reason: input.reason ?? null,
      })
      .onConflictDoUpdate({
        target: [
          notification.userId,
          notification.kind,
          notification.targetKind,
          notification.targetId,
        ],
        // Matches the PARTIAL unique index — without it Postgres has no unique
        // constraint to arbitrate on and the statement errors.
        targetWhere: isNull(notification.readAt),
        set: {
          count: sql`${notification.count} + 1`,
          lastActorUserId: stored,
          lastActorAt: now,
          reason: input.reason ?? null,
        },
      });
  } catch (err) {
    // Invariant 2: the caller's action already happened. Losing the inbox row
    // is a bug worth seeing, never a reason to fail the user's write.
    reportError("community.notify", err, {
      userId: input.userId,
      kind: input.kind,
      targetKind: input.targetKind,
    });
  }
}

/**
 * Notify whoever OWNS a public target — the shape reactions and comments need
 * ("someone did a thing to your content"). Resolves the recipient through the
 * one owner resolver (`targets.ts`), so no call site hand-joins its own idea of
 * ownership. A target with no resolvable owner (deleted account) notifies
 * nobody.
 */
export async function notifyTargetOwner(input: {
  kind: NotificationKind;
  targetKind: CommunityTargetKind;
  targetId: string;
  actorUserId?: string | null;
  anonymousActor?: boolean;
}): Promise<void> {
  try {
    const owner = await targetOwner(input.targetKind, input.targetId);
    if (!owner) return;
    await notify({ ...input, userId: owner });
  } catch (err) {
    reportError("community.notify.owner", err, {
      kind: input.kind,
      targetKind: input.targetKind,
    });
  }
}

/**
 * Fan one event out to many recipients — §10.4's "one notification row per
 * holder" (a new character version). ONE multi-row upsert, so a character with
 * a thousand holders costs one statement, not a thousand round trips.
 * <!-- ponytail: still linear in holders. The row count is the product's, not
 *      the query's; a batch/queue job is the fix if a character ever has enough
 *      holders for the INSERT itself to matter. -->
 */
export async function notifyMany(
  userIds: string[],
  input: Omit<NotifyInput, "userId">,
): Promise<number> {
  const actor = input.actorUserId ?? null;
  const recipients = [...new Set(userIds)].filter((id) => id && id !== actor);
  if (recipients.length === 0) return 0;
  const stored =
    input.kind === "reacted" || input.kind === "content_removed" || input.anonymousActor
      ? null
      : actor;
  try {
    const now = nowMs();
    await db
      .insert(notification)
      .values(
        recipients.map((userId) => ({
          id: randomUUID(),
          userId,
          kind: input.kind,
          targetKind: input.targetKind,
          targetId: input.targetId,
          count: 1,
          lastActorUserId: stored,
          lastActorAt: now,
          createdAt: now,
          reason: input.reason ?? null,
        })),
      )
      .onConflictDoUpdate({
        target: [
          notification.userId,
          notification.kind,
          notification.targetKind,
          notification.targetId,
        ],
        targetWhere: isNull(notification.readAt),
        set: {
          count: sql`${notification.count} + 1`,
          lastActorUserId: stored,
          lastActorAt: now,
          reason: input.reason ?? null,
        },
      });
    return recipients.length;
  } catch (err) {
    reportError("community.notify.many", err, {
      kind: input.kind,
      targetKind: input.targetKind,
      recipients: recipients.length,
    });
    return 0;
  }
}

// ── Read ─────────────────────────────────────────────────────────────────────

/** How many entries `/inbox` shows. Capped and DISCLOSED rather than paginated,
 *  the same posture as the gallery's 24 and favorites' 60. */
export const INBOX_PAGE_SIZE = 50;

export interface InboxEntry {
  id: string;
  kind: NotificationKind;
  /** The bolded lead of the sentence (wireframe §3b) — an actor or a count. */
  lead: string;
  /** The rest of the sentence. */
  rest: string;
  /** Where the whole row goes. Null when the target can't be resolved to a
   *  page (a removed comment, a bio) — the row still renders, unlinked. */
  href: string | null;
  /** The right-hand thumbnail, when the target kind has art. */
  imageUrl: string | null;
  /** The ACTOR's profile avatar — the row's left-hand affordance (§3b). Null
   *  whenever no actor is stored: a reaction (decision 17 keeps counts without
   *  people), an anonymous publisher, a moderation removal, or an actor with no
   *  profile avatar. Those rows fall back to the event glyph. */
  actorAvatarUrl: string | null;
  /** `content_removed` only: the reason CATEGORY's label, rendered in the row's
   *  own panel rather than folded into the sentence. */
  reasonLabel: string | null;
  /** The meta line's event-type label. */
  label: string;
  at: number;
  unread: boolean;
}

/** The unread badge. Served by `notification_open_idx` (leading `user_id`,
 *  partial on exactly this predicate) — an index-only count, no table reads. */
export async function countUnread(userId: string): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(notification)
    .where(and(eq(notification.userId, userId), isNull(notification.readAt)));
  return rows[0]?.n ?? 0;
}

/**
 * Close every open row for this user. Called by `/inbox` during its own render
 * — the same posture as 6a's view counter: seeing the list IS reading it, so
 * there is no beacon, no mutation endpoint and no `PUBLIC_PATHS` edit, and the
 * badge clears with JS off. The page reads the rows FIRST, so the visit that
 * clears them is also the one that renders them as unread.
 */
export async function markAllRead(userId: string): Promise<number> {
  const rows = await db
    .update(notification)
    .set({ readAt: nowMs() })
    .where(and(eq(notification.userId, userId), isNull(notification.readAt)))
    .returning({ id: notification.id });
  return rows.length;
}

/** One resolved target: what to call it, where it goes, what it looks like. */
export interface TargetDisplay {
  label: string | null;
  href: string | null;
  imageUrl: string | null;
}

// The ONE noun list (types.ts) with a single documented override: an inbox
// sentence names the thing it can LINK to, and a message's page is its story
// ("on a message in your story “X”"), whose title is the label we resolved.
const NOUNS: Record<CommunityTargetKind, string> = {
  ...TARGET_KIND_LABELS,
  chat_message: "story",
};

/** The map key `resolveTargets` returns — exported with it (7b's queue looks
 *  targets up by the same pair, and two spellings of one key is rule 3). */
export function targetDisplayKey(kind: CommunityTargetKind, id: string): string {
  return `${kind}:${id}`;
}
const key = targetDisplayKey;

/**
 * Resolve every target on the page in ONE query per kind present (never one per
 * row). Liveness is deliberately NOT filtered: a `content_removed` entry is
 * *about* something that stopped being live, and a tombstoned story still has a
 * title to name. The page's own gates handle what happens when the link is
 * followed.
 *
 * Shared with slice 7b's moderation queue — a queue row and an inbox row want
 * exactly the same three things (label, href, thumb) about an arbitrary
 * polymorphic target, and resolving that twice is how the two surfaces start
 * disagreeing about what a removed story is called.
 */
export async function resolveTargets(
  rows: { targetKind: CommunityTargetKind; targetId: string }[],
): Promise<Map<string, TargetDisplay>> {
  const byKind = new Map<CommunityTargetKind, Set<string>>();
  for (const r of rows) {
    let ids = byKind.get(r.targetKind);
    if (!ids) {
      ids = new Set();
      byKind.set(r.targetKind, ids);
    }
    // A chat_message target is `publishedChatId:seq` — the STORY is what
    // resolves and what the row links to.
    const id =
      r.targetKind === "chat_message"
        ? (parseChatMessageTargetId(r.targetId)?.publishedChatId ?? r.targetId)
        : r.targetId;
    ids.add(id);
  }
  const out = new Map<string, TargetDisplay>();

  const characterIds = [...(byKind.get("character") ?? [])];
  if (characterIds.length > 0) {
    const catalog = await db
      .select(publishedCardColumns)
      .from(publishedCharacter)
      .where(sql`${publishedCharacter.publicId} = ANY(${sql.param(characterIds)}::text[])`);
    for (const card of await toPublishedCards(catalog)) {
      out.set(key("character", card.publicId), {
        label: card.name,
        href: card.url,
        // `imageUrl` is polymorphic (an avatar OR a generated image), so the
        // inbox row cannot size it; its 40 px lead / 36×48 trail box is fixed
        // by the row type, so the tier is chosen here: the peek.
        imageUrl: publicAvatarApi(card.cardId, AVATAR_PEEK_WIDTH),
      });
    }
  }

  const chatIds = [
    ...new Set([...(byKind.get("chat") ?? []), ...(byKind.get("chat_message") ?? [])]),
  ];
  if (chatIds.length > 0) {
    const chats = await db
      .select({ publicId: publishedChat.publicId, title: publishedChat.title })
      .from(publishedChat)
      .where(sql`${publishedChat.publicId} = ANY(${sql.param(chatIds)}::text[])`);
    for (const c of chats) {
      const display: TargetDisplay = {
        label: c.title,
        href: publishedChatUrl(c.publicId, c.title),
        imageUrl: null,
      };
      out.set(key("chat", c.publicId), display);
      out.set(key("chat_message", c.publicId), display);
    }
  }

  const imageIds = [...(byKind.get("image") ?? [])];
  if (imageIds.length > 0) {
    const images = await db
      .select({
        publicId: publishedImage.publicId,
        hash: publishedImage.hash,
        characterPublicId: publishedImage.characterPublicId,
      })
      .from(publishedImage)
      .where(sql`${publishedImage.publicId} = ANY(${sql.param(imageIds)}::text[])`);
    for (const i of images) {
      out.set(key("image", i.publicId), {
        label: null,
        // The lightbox is a VIEW of the character page (§3.3), not a route.
        href: publishedImageUrl(i.publicId),
        // RELATIVE path (like every other <img> surface) — the absolute
        // `imageUrl()` builds on the configured app origin, which breaks the
        // thumbnail on any host/port that differs from it (found by the 7a
        // browser pass on an odd-port dev server).
        // A 40 px inbox thumb: the tile, never the master (derivatives §3.3).
        imageUrl: imageTilePath(i.hash),
      });
    }
  }

  const personaIds = [...(byKind.get("persona") ?? [])];
  if (personaIds.length > 0) {
    const personas = await db
      .select({ publicId: publishedPersona.publicId, name: publishedPersonaVersion.name })
      .from(publishedPersona)
      .innerJoin(
        publishedPersonaVersion,
        and(
          eq(publishedPersonaVersion.publicId, publishedPersona.publicId),
          eq(publishedPersonaVersion.seq, publishedPersona.currentSeq),
        ),
      )
      .where(sql`${publishedPersona.publicId} = ANY(${sql.param(personaIds)}::text[])`);
    for (const p of personas) {
      out.set(key("persona", p.publicId), {
        label: p.name,
        href: personaUrl(p.publicId, p.name),
        imageUrl: null,
      });
    }
  }

  // ponytail: `comment` and `bio` targets resolve to no page — they exist only
  // for slice 7's `content_removed`, where the sentence ("your comment was
  // removed") is the whole message and there is nothing left to link to.
  return out;
}

/** `@handle`, falling back to the display name, and never naming a banned
 *  account (§5 treats a ban as the account-deletion tombstone). */
function actorName(actor: { name: string; handle: string | null; banned: boolean } | undefined) {
  if (!actor || actor.banned) return null;
  return actor.handle ? `@${actor.handle}` : actor.name || null;
}

/** The sentence for one entry. Exhaustive over the kind union (a new kind is a
 *  compile error here, never an entry that renders blank). */
function sentence(
  kind: NotificationKind,
  count: number,
  actor: string | null,
  targetKind: CommunityTargetKind,
  label: string | null,
  reason: ReportReason | null,
): { lead: string; rest: string } {
  const noun = NOUNS[targetKind];
  const named = label ? `“${label}”` : `your ${noun}`;
  const yours = label ? `your ${noun} ${named}` : `your ${noun}`;
  const who = actor ?? "Someone";
  switch (kind) {
    case "reacted":
      // EVENTS, not people: with no actor ids (decision 17) there is nobody to
      // de-duplicate by, so "3 people" would be a claim we can't back.
      return {
        lead: count === 1 ? "A new reaction" : `${count} new reactions`,
        rest:
          targetKind === "chat_message" ? `on a message in ${yours}` : `on ${yours}`,
      };
    case "commented":
      return count === 1
        ? { lead: who, rest: `commented on ${yours}` }
        : { lead: `${count} new comments`, rest: `on ${yours}` };
    case "forked":
      return count === 1
        ? { lead: who, rest: `forked ${yours}` }
        : { lead: `${count} new forks`, rest: `of ${yours}` };
    case "fork_published":
      // The target is the fork, not the original, so the label would name THEIR
      // story — deliberately unused here.
      return { lead: who, rest: "published a fork of your story" };
    case "remixed":
      return count === 1
        ? { lead: who, rest: `remixed ${yours}` }
        : { lead: `${count} new remixes`, rest: `of ${yours}` };
    case "remix_published":
      // The target here is the REMIX's own page — the interesting thing to open.
      return {
        lead: who,
        rest: label
          ? `published “${label}”, a remix of your character`
          : "published a remix of your character",
      };
    case "content_removed":
      // §5: the author is told the reason CATEGORY — the closed label, never the
      // reporter's free text. The category itself rides `reasonLabel` into the
      // row's own red panel (retention §3b), so the sentence stays a sentence.
      return { lead: `Your ${noun}`, rest: "was removed by moderation" };
    case "character_updated":
      // The recipient HOLDS this character; they don't own it — "your character"
      // would be a lie, and §10.4's whole point is that their copy is theirs.
      return {
        lead: who,
        rest: `published a new version of ${label ? named : "a character you use"}`,
      };
    case "story_published":
      // The recipient HOLDS this character (§10.4, the `character_updated`
      // posture) — the target is the character, so the row opens its stories
      // shelf. An anonymous publisher stores no actor → "Someone".
      return count === 1
        ? {
            lead: who,
            rest: `published a story with ${label ? named : "a character you chat with"}`,
          }
        : {
            lead: `${count} new stories`,
            rest: `with ${label ? named : "a character you chat with"}`,
          };
    case "build_ready":
      // A system event about the recipient's OWN character (creator v2 §05b:
      // "«name» is ready · Chat →") — no actor to name, ever; the "Chat →"
      // affordance is the row's href, not part of the sentence.
      return {
        lead: label ? `“${label}”` : "Your character",
        rest: "is ready",
      };
    default:
      return assertNever(kind);
  }
}

/**
 * Resolve `build_ready` targets — the one PRIVATE-target kind. The target id is
 * a `character_lineage.shortId` owned by the RECIPIENT, so this is a
 * userId-scoped read (rule 6) against the private tables, not the published_*
 * lookups `resolveTargets` does. A deleted character simply resolves to nothing
 * and the row renders unlinked, like any other dead target.
 */
async function resolvePrivateBuilds(
  userId: string,
  refs: string[],
): Promise<Map<string, TargetDisplay>> {
  const out = new Map<string, TargetDisplay>();
  if (refs.length === 0) return out;
  const rows = await db
    .select({
      shortId: characterLineage.shortId,
      cardId: characterLineage.currentCardId,
      name: sql<string | null>`${characterCard.card}->>'name'`,
      avatarHash: characterCard.avatarHash,
    })
    .from(characterLineage)
    .leftJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
    .where(and(eq(characterLineage.userId, userId), inArray(characterLineage.shortId, refs)));
  for (const r of rows) {
    out.set(r.shortId, {
      label: r.name || null,
      // "Chat →" — the row goes straight into a fresh chat, per §05b.
      href: chatUrl(r.shortId),
      // Null while the portrait is still rendering (the card is chattable
      // before it lands).
      imageUrl: r.avatarHash ? characterAvatarUrl(r.cardId, AVATAR_PEEK_WIDTH) : null,
    });
  }
  return out;
}

/**
 * The inbox, newest event first. One query for the rows, one for the actors,
 * and one per target KIND present — never one per row.
 */
export async function listInbox(
  userId: string,
  limit = INBOX_PAGE_SIZE,
): Promise<InboxEntry[]> {
  const rows = await db
    .select()
    .from(notification)
    .where(eq(notification.userId, userId))
    .orderBy(desc(notification.lastActorAt))
    .limit(limit);
  if (rows.length === 0) return [];

  // The CHECK constraints pin both columns to their unions; narrow, don't cast
  // wide (rule 10) — a value the union lost simply stops rendering.
  const typed = rows.flatMap((r) => {
    const kind = r.kind as NotificationKind;
    const targetKind = r.targetKind as CommunityTargetKind;
    return kind in NOTIFICATION_KIND_LABELS && targetKind in NOUNS
      ? [{ ...r, kind, targetKind }]
      : [];
  });

  const [actors, targets, privateBuilds] = await Promise.all([
    attributionUsers(typed.map((r) => r.lastActorUserId ?? "")),
    // build_ready rows are deliberately EXCLUDED from the shared resolver: their
    // target is the recipient's own private character (a lineage shortId), which
    // the published_* lookups can't see — and the resolver is shared with the
    // moderation queue, so it must not grow a userId parameter for one kind.
    resolveTargets(typed.filter((r) => r.kind !== "build_ready")),
    resolvePrivateBuilds(
      userId,
      typed.filter((r) => r.kind === "build_ready").map((r) => r.targetId),
    ),
  ]);

  return typed.map((r) => {
    const id =
      r.targetKind === "chat_message"
        ? (parseChatMessageTargetId(r.targetId)?.publishedChatId ?? r.targetId)
        : r.targetId;
    const display =
      r.kind === "build_ready"
        ? privateBuilds.get(r.targetId)
        : targets.get(key(r.targetKind, id));
    // The CHECK pins the column to the union ∪ NULL; narrow, don't cast wide.
    const reason = (REPORT_REASONS as readonly string[]).includes(r.reason ?? "")
      ? (r.reason as ReportReason)
      : null;
    const actor = r.lastActorUserId ? actors.get(r.lastActorUserId) : undefined;
    const { lead, rest } = sentence(
      r.kind,
      r.count,
      actor ? actorName(actor) : null,
      r.targetKind,
      display?.label ?? null,
      reason,
    );
    return {
      id: r.id,
      kind: r.kind,
      lead,
      rest,
      href: display?.href ?? null,
      imageUrl: display?.imageUrl ?? null,
      // A banned actor is flattened away exactly as `actorName` flattens their
      // name (§5) — no face for someone the platform removed.
      actorAvatarUrl: actor && !actor.banned ? actor.avatarUrl : null,
      reasonLabel: reason ? REPORT_REASON_LABELS[reason] : null,
      label: NOTIFICATION_KIND_LABELS[r.kind],
      at: r.lastActorAt,
      unread: r.readAt === null,
    };
  });
}
