import { and, eq, sql } from "drizzle-orm";
import { db, userMoment } from "@/db";
import { MS_PER_DAY, nowMs } from "@/lib/now";
import { ASK_MAX_SHOWS, ASK_RESHOW_DAYS, MEMBER_RECHECK_DAYS, MOMENT_KEYS, type MomentAction, type MomentKey } from "@/lib/moments/keys";
import { discordAccountId, isGuildMember, membershipLookupEnabled } from "@/lib/discord/guild-membership";

/**
 * The server-owned moments store (docs/features/celebrations.md §Server-owned
 * moments). Every read and write is scoped by `userId` (hygiene rule 6); the
 * client only renders and holds, it never computes eligibility.
 *
 * `pendingMoments` is THE eligibility predicate — the one place that says
 * whether an ask may show. Per key, in order:
 *   1. the row policy (the same for every ask): no `dismissed_at`, no
 *      `clicked_at`, `shown_count < ASK_MAX_SHOWS`, and `last_shown_at` null or
 *      older than `ASK_RESHOW_DAYS`;
 *   2. the key's VALUE gate — the ask fires after value, never after a page:
 *      `discord_ask` needs at least one chat message sent by this user;
 *   3. the key's ALREADY-IN check (Session 3), asked LAST so it only runs when
 *      the ask would otherwise be pending: `discord_ask` is not pending when
 *      the user signed in with Discord AND the bot sees them in the guild. The
 *      answer is cached on the row (`member_checked_at` / `is_member`) and
 *      re-read at most once per `MEMBER_RECHECK_DAYS`, so the per-navigation
 *      poll never calls Discord more than once a week per user; an email-only
 *      user never triggers a call at all. Unknown (null) is cached too and
 *      means ASK. Tests may replace the whole step through `isAlreadyMember`.
 */

/** Pure: does a row's history still allow another show at `now`? */
export function rowAllowsShow(
  row: { shownCount: number; lastShownAt: number | null; dismissedAt: number | null; clickedAt: number | null } | undefined,
  now: number,
): boolean {
  if (!row) return true;
  if (row.dismissedAt !== null || row.clickedAt !== null) return false;
  if (row.shownCount >= ASK_MAX_SHOWS) return false;
  return row.lastShownAt === null || now - row.lastShownAt >= ASK_RESHOW_DAYS * MS_PER_DAY;
}

/**
 * Has this user ever sent a chat message? EXISTS over their OWN chats
 * (`chat_user_idx`) into `chat_message` (`chat_message_chat_idx`); a
 * character-only chat (opener, greetings) does not count. Soft-deleted chats
 * still count — the value was delivered.
 */
export async function hasSentChatMessage(userId: string): Promise<boolean> {
  const rows = await db.execute<{ sent: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM chat c
      JOIN chat_message m ON m.chat_id = c.id
      WHERE c.user_id = ${userId} AND m.role = 'user'
    ) AS sent`);
  return rows.rows[0]?.sent === true;
}

/** Per-key value gate — keyed by the union, so a new key without one is a compile error. */
const VALUE_GATE: Record<MomentKey, (userId: string) => Promise<boolean>> = {
  discord_ask: hasSentChatMessage,
};

/** The cached half of a row the already-in check reads and stamps. */
type MembershipCache = { memberCheckedAt: number | null; isMember: boolean | null };

/** Fresh enough to trust: stamped within MEMBER_RECHECK_DAYS. */
function membershipCacheFresh(row: MembershipCache | undefined, now: number): boolean {
  return row?.memberCheckedAt != null && now - row.memberCheckedAt < MEMBER_RECHECK_DAYS * MS_PER_DAY;
}

/**
 * `discord_ask`'s already-in check. Reads the cache first; otherwise ONE
 * Discord read (only for a Discord-linked user, only with a bot token) whose
 * answer — including unknown — is stamped so the next week's polls are free.
 */
async function discordAlreadyIn(userId: string, key: MomentKey, row: MembershipCache | undefined, now: number): Promise<boolean> {
  if (membershipCacheFresh(row, now)) return row?.isMember === true;
  if (!membershipLookupEnabled()) return false;
  const discordId = await discordAccountId(userId);
  if (!discordId) return false;
  const member = await isGuildMember(discordId);
  await recordMembership(userId, key, member, now);
  return member === true;
}

/** Per-key already-in check — keyed by the union, so a new key must say whether it has one. */
const ALREADY_IN: Record<MomentKey, (userId: string, key: MomentKey, row: MembershipCache | undefined, now: number) => Promise<boolean>> = {
  discord_ask: discordAlreadyIn,
};

/** Per-key config switch: an ask whose surface is unconfigured never pends. */
const CONFIGURED: Record<MomentKey, () => boolean> = {
  discord_ask: () => Boolean(process.env.NEXT_PUBLIC_DISCORD_INVITE_URL),
};

export interface PendingOptions {
  /** The clock — injected by tests; defaults to the real one. */
  now?: number;
  /** Test override of the already-in step: `true` = already in (never ask); `false` = ask. */
  isAlreadyMember?: (key: MomentKey) => Promise<boolean>;
}

/** The asks this user may be shown right now, in key order. */
export async function pendingMoments(userId: string, opts: PendingOptions = {}): Promise<MomentKey[]> {
  const now = opts.now ?? nowMs();
  const rows = await db
    .select({
      key: userMoment.key,
      shownCount: userMoment.shownCount,
      lastShownAt: userMoment.lastShownAt,
      dismissedAt: userMoment.dismissedAt,
      clickedAt: userMoment.clickedAt,
      memberCheckedAt: userMoment.memberCheckedAt,
      isMember: userMoment.isMember,
    })
    .from(userMoment)
    .where(eq(userMoment.userId, userId));
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const pending: MomentKey[] = [];
  for (const key of MOMENT_KEYS) {
    if (!CONFIGURED[key]()) continue;
    const row = byKey.get(key);
    if (!rowAllowsShow(row, now)) continue;
    if (!(await VALUE_GATE[key](userId))) continue;
    const alreadyIn = opts.isAlreadyMember ? await opts.isAlreadyMember(key) : await ALREADY_IN[key](userId, key, row, now);
    if (alreadyIn) continue;
    pending.push(key);
  }
  return pending;
}

/** The shell's read (no live call): is this user cached as already in, for the nav label? */
export async function isCachedMember(userId: string, key: MomentKey): Promise<boolean> {
  const rows = await db
    .select({ isMember: userMoment.isMember })
    .from(userMoment)
    .where(and(eq(userMoment.userId, userId), eq(userMoment.key, key)));
  return rows[0]?.isMember === true;
}

/** Stamp the already-in answer (true / false / null = unknown) — the cache the poll reads for a week. */
export async function recordMembership(userId: string, key: MomentKey, isMember: boolean | null, now = nowMs()): Promise<void> {
  await db
    .insert(userMoment)
    .values({ userId, key, memberCheckedAt: now, isMember })
    .onConflictDoUpdate({ target: [userMoment.userId, userMoment.key], set: { memberCheckedAt: now, isMember } });
}

/** The card actually SHOWED: shown_count + 1, first/last stamped. */
export async function recordMomentShown(userId: string, key: MomentKey, now = nowMs()): Promise<void> {
  await db
    .insert(userMoment)
    .values({ userId, key, shownCount: 1, firstShownAt: now, lastShownAt: now })
    .onConflictDoUpdate({
      target: [userMoment.userId, userMoment.key],
      set: {
        shownCount: sql`${userMoment.shownCount} + 1`,
        firstShownAt: sql`coalesce(${userMoment.firstShownAt}, ${now})`,
        lastShownAt: now,
      },
    });
}

/** The user answered: the FIRST answer sticks (a later one never moves the stamp). */
export async function recordMomentAction(
  userId: string,
  key: MomentKey,
  action: Exclude<MomentAction, "shown">,
  now = nowMs(),
): Promise<void> {
  const column = action === "dismissed" ? userMoment.dismissedAt : userMoment.clickedAt;
  await db
    .insert(userMoment)
    .values({ userId, key, [action === "dismissed" ? "dismissedAt" : "clickedAt"]: now })
    .onConflictDoUpdate({
      target: [userMoment.userId, userMoment.key],
      set: { [action === "dismissed" ? "dismissedAt" : "clickedAt"]: sql`coalesce(${column}, ${now})` },
    });
}

/** ONE door for every client report (the route calls this, never the two above). */
export async function recordMoment(userId: string, key: MomentKey, action: MomentAction): Promise<void> {
  if (action === "shown") await recordMomentShown(userId, key);
  else await recordMomentAction(userId, key, action);
}

/** Test/inspection read of the caller's own row. */
export async function readMoment(userId: string, key: MomentKey) {
  const rows = await db
    .select()
    .from(userMoment)
    .where(and(eq(userMoment.userId, userId), eq(userMoment.key, key)));
  return rows[0] ?? null;
}

/** Account deletion (lib/auth/account-cleanup.ts): the rows go with the account. */
export async function deleteMomentsForUser(userId: string): Promise<number> {
  const rows = await db.delete(userMoment).where(eq(userMoment.userId, userId)).returning({ key: userMoment.key });
  return rows.length;
}
