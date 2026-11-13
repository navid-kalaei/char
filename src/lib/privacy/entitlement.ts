// THE private-chats entitlement predicate (private-encrypted-chats.md §11.2,
// §11.9 gap 5): one function, so every gate asks the same question. Kept light
// (one indexed read, no wallet/email imports) because the chat store and the
// chat routes import it.
//
// What it gates: CREATING and CONTINUING a private chat. Never reading,
// exporting, deleting, copying out or publishing a copy — stored protection
// never lapses.

import { NextResponse } from "next/server";
import { and, eq, gt, sql } from "drizzle-orm";
import { chat, chatDeleted, db, privacyPass, usageEvent, walletReserve } from "@/db/index";
import { privateChatsEnabled } from "@/lib/chat/private-chat";
import { isEntitledState, passState } from "@/lib/privacy/pass-state";
import { PRIVATE_PASS_LAPSED_CODE } from "@/lib/privacy/pass-schema";

/** Launch switch on AND the pass is active or in grace. A Premium tier, when
 *  one exists, joins HERE (gap 5) — never as a second check at a call site. */
export async function privateChatsEntitled(userId: string, now: number = Date.now()): Promise<boolean> {
  if (!privateChatsEnabled()) return false;
  const rows = await db
    .select({ periodEnd: privacyPass.periodEnd, autoRenew: privacyPass.autoRenew, endedAt: privacyPass.endedAt })
    .from(privacyPass)
    .where(eq(privacyPass.userId, userId))
    .limit(1);
  return isEntitledState(passState(rows[0], now));
}

/** The ONE refusal a lapsed user's private-chat write gets. */
export function privatePassLapsedResponse(): NextResponse {
  return NextResponse.json(
    { code: PRIVATE_PASS_LAPSED_CODE, error: "Private chats need an active Privacy Pass. Get one to continue this chat." },
    { status: 403 },
  );
}

/**
 * A private turn that STARTED before the pass lapsed may still persist its
 * reply (§11.2): the browser encrypts the streamed reply and appends it only
 * after the stream ends, which can be after the lapse instant. Such a turn left
 * a trace for this chat within the window — its `wallet_reserve` hold (written
 * before the stream, managed turns) or its `usage_event` row (written at
 * metering, BYOK turns too). 10 minutes comfortably exceeds the longest turn
 * (the reserve TTL, billing/timing.ts).
 */
export const IN_FLIGHT_TURN_WINDOW_MINUTES = 10;

export async function privateTurnRecentlyStarted(userId: string, chatId: string): Promise<boolean> {
  const since = sql`now() - make_interval(mins => ${IN_FLIGHT_TURN_WINDOW_MINUTES})`;
  // usage_event first: (user_id, created_at) index range — the common hit.
  const usage = await db
    .select({ one: sql<number>`1` })
    .from(usageEvent)
    .where(and(eq(usageEvent.userId, userId), eq(usageEvent.chatId, chatId), gt(usageEvent.createdAt, since)))
    .limit(1);
  if (usage.length > 0) return true;
  // The reserve covers a managed reply appended before its (fire-and-forget)
  // usage row landed. ponytail: wallet_reserve has no (user_id, created_at)
  // index, so this walks the user's reserves via (user_id, status) — fine on
  // this rare path (a LAPSED user's append only); add the index if it shows up.
  const reserve = await db
    .select({ one: sql<number>`1` })
    .from(walletReserve)
    .where(and(eq(walletReserve.userId, userId), eq(walletReserve.chatId, chatId), gt(walletReserve.createdAt, since)))
    .limit(1);
  return reserve.length > 0;
}

/**
 * Must this account keep two-factor on? (§11.2: "Mandatory 2FA stays on after a
 * lapse — the account still holds private chats.") True while a pass is active
 * or in grace (regardless of the launch switch), or while the user owns ANY
 * live (not trashed) private chat. The Better Auth before-hook on `/two-factor/disable` asks this.
 */
export async function twoFactorLockedByPrivate(userId: string, now: number = Date.now()): Promise<boolean> {
  const [pass, priv] = await Promise.all([
    db
      .select({ periodEnd: privacyPass.periodEnd, autoRenew: privacyPass.autoRenew, endedAt: privacyPass.endedAt })
      .from(privacyPass)
      .where(eq(privacyPass.userId, userId))
      .limit(1),
    db
      .select({ one: sql<number>`1` })
      .from(chat)
      // LIVE private chats only (the same "live" the ceiling counts): a
      // trashed chat can't be opened again, so it must not pin 2FA forever.
      .where(
        and(
          eq(chat.userId, userId),
          eq(chat.private, true),
          sql`NOT EXISTS (SELECT 1 FROM ${chatDeleted} WHERE ${chatDeleted.itemId} = ${chat.id} AND ${chatDeleted.userId} = ${userId})`,
        ),
      )
      .limit(1),
  ]);
  return isEntitledState(passState(pass[0], now)) || priv.length > 0;
}
