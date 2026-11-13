// Billing notification emails — low-balance notice + top-up receipt. All
// best-effort and out-of-band (fire-and-forget from the settle/webhook paths,
// never delaying a turn), and provider-neutral: every payment rail's webhook
// handler sends its receipts through here.

import { eq } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db } from "@/db/index";
// `user` is Better-Auth-owned (excluded from the schema barrel) but still has a
// typed handle here for the query builder.
import { user } from "@/db/schema/auth";
import { getBalance } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { LOW_BALANCE_USD } from "@/lib/billing/timing";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { getCard } from "@/lib/characters/character-store";
import { publishedCharacterForCard } from "@/lib/characters/published-catalog";
import { sendEmail } from "@/lib/email/send";
import {
  emailCharacter,
  lowBalanceNoticeEmail,
  topupReceiptEmail,
  type EmailCharacter,
  type Greetable,
} from "@/lib/email/templates";
import { sweepMap } from "@/lib/utils";

/** Who a receipt/notice goes to: the verified email plus the name pieces the
 * mail greets by. Read from the Better Auth user table (webhook and settle paths
 * have no session). Null if unknown. */
export async function recipientForUser(
  userId: string
): Promise<({ email: string } & Greetable) | null> {
  try {
    const rows = await db
      .select({ email: user.email, name: user.name, handle: user.handle })
      .from(user)
      .where(eq(user.id, userId));
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/** The verified user's email only. */
export async function emailForUser(userId: string): Promise<string | null> {
  return (await recipientForUser(userId))?.email ?? null;
}

/** Top-up receipt, best-effort (failure is logged and swallowed — the credit
 * itself already landed). `ref` is the provider's checkout/session reference. */
export async function sendReceipt(
  userId: string,
  amountMicro: number,
  balanceMicro: number,
  ref: string
): Promise<void> {
  try {
    const who = await recipientForUser(userId);
    if (!who) return;
    await sendEmail(
      topupReceiptEmail(
        who.email,
        amountMicro / MICRO_PER_USD,
        balanceMicro / MICRO_PER_USD,
        ref,
        who
      )
    );
  } catch (err) {
    console.warn("[billing] receipt email failed (swallowed):", err);
  }
}

/** Notify when available balance drops below this (µUSD) — the ONE threshold
 * in billing/timing.ts, shared with the sidebar wallet row's warning tint. */
const LOW_BALANCE_MICRO = LOW_BALANCE_USD * MICRO_PER_USD;
/** Don't re-notify the same user within this window. */
const DEBOUNCE_MS = 24 * 60 * 60 * 1000;

const lastNotified = new Map<string, number>();

/**
 * ONE billing notice per user per day: the low-balance notice and the Privacy
 * Pass renewal warning both claim this slot, so they never land the same day
 * (private-encrypted-chats.md §11.4). Returns true if the caller may send.
 * ponytail: per-process memory — resets on restart and is per-replica; upgrade
 * to a persisted stamp (a column or table row) if a second replica or restarts
 * make double notices real.
 */
export function claimBillingNoticeSlot(userId: string, now: number = Date.now()): boolean {
  const prev = lastNotified.get(userId) ?? 0;
  if (now - prev < DEBOUNCE_MS) return false;
  lastNotified.set(userId, now);
  // Bound the map on a long-lived process; entries still inside the window keep gating.
  sweepMap(lastNotified, 5000, (ts) => now - ts >= DEBOUNCE_MS);
  return true;
}

function topupUrl(): string {
  return `${resolveAppUrl()}/settings/billing`;
}

/**
 * The character whose turn tripped the notice. The name comes from the chat's
 * pinned card (the user's own chat — the cardId arrives from their settle, and
 * the mail goes to them); the portrait only when that card is PUBLISHED, since
 * `/api/public-avatars` is the one avatar URL a mail client can fetch with no
 * session. A private character is named, not pictured. Null on any miss — the
 * notice then just has no scene.
 */
async function sceneForCard(cardId: string): Promise<EmailCharacter | null> {
  const rec = await getCard(cardId);
  const name = rec?.card.name?.trim();
  if (!name) return null;
  const published = await publishedCharacterForCard(cardId);
  return emailCharacter(name, cardId, published?.publicId ?? null);
}

export async function maybeNotifyLowBalance(
  userId: string,
  opts: { cardId?: string; now?: number } = {}
): Promise<void> {
  const now = opts.now ?? Date.now();
  try {
    const { availableMicro } = await getBalance(userId);
    if (availableMicro >= LOW_BALANCE_MICRO) return;
    if (!claimBillingNoticeSlot(userId, now)) return;
    const who = await recipientForUser(userId);
    if (!who) return;
    const scene = opts.cardId ? await sceneForCard(opts.cardId).catch(() => null) : null;
    await sendEmail(
      lowBalanceNoticeEmail(who.email, availableMicro / MICRO_PER_USD, topupUrl(), who, scene)
    );
  } catch (err) {
    console.warn("[billing] low-balance notice failed (swallowed):", err);
  }
}
