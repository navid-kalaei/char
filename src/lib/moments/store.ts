import { and, eq, sql } from "drizzle-orm";
import { db, userMoment } from "@/db";
import { MS_PER_DAY, nowMs } from "@/lib/now";
import { ASK_MAX_SHOWS, ASK_RESHOW_DAYS, MOMENT_KEYS, type MomentAction, type MomentKey } from "@/lib/moments/keys";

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
 *   3. the caller's `isAlreadyMember` (Session 3's membership check), asked
 *      LAST so it only runs when the ask would otherwise be pending.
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

/** Per-key config switch: an ask whose surface is unconfigured never pends. */
const CONFIGURED: Record<MomentKey, () => boolean> = {
  discord_ask: () => Boolean(process.env.NEXT_PUBLIC_DISCORD_INVITE_URL),
};

export interface PendingOptions {
  /** The clock — injected by tests; defaults to the real one. */
  now?: number;
  /** Session 3's seam: `true` = already in (never ask); `false`/unknown = ask. */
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
    })
    .from(userMoment)
    .where(eq(userMoment.userId, userId));
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const pending: MomentKey[] = [];
  for (const key of MOMENT_KEYS) {
    if (!CONFIGURED[key]()) continue;
    if (!rowAllowsShow(byKey.get(key), now)) continue;
    if (!(await VALUE_GATE[key](userId))) continue;
    if (opts.isAlreadyMember && (await opts.isAlreadyMember(key))) continue;
    pending.push(key);
  }
  return pending;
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
