// The app's ONE rate limiter. Coarse, Postgres-backed, fixed-window.
//
// It began life as the per-user brake on /api/chat (billing/chat-rate-limit.ts) and
// was generalized here when chat import/export needed limiting too. The generalization
// is a BUCKET column, and it is load-bearing: the old query counted every row for a
// user, so reusing the table as-is would have made importing a chat eat into the
// user's message allowance (and vice versa). A bucket keeps each limited action on
// its own budget, and lets the same machinery limit a per-IP subject (a hashed IP)
// alongside a per-user one.
//
// Hard cap per subject (image-flows audit CH-M1): count + insert run inside ONE
// transaction under a per-(bucket, subject) advisory lock — the pattern of
// `mutateDoc` / `withChatTx` — so a burst of N parallel requests (the image
// bar fires a whole press in one tick) admits exactly the cap, on every
// replica. It fails OPEN by default: a limiter hiccup must never lock a paying
// user out of their own data. The exception is `FAIL_CLOSED`: buckets whose hit
// is a PLATFORM cost or a money grant answer "try again shortly" on a DB error
// rather than waving an unmetered request through.

import { and, eq, lt, sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db, chatRateHit } from "@/db/index";
import {
  MINUTE_WINDOW_MINUTES,
  DAY_WINDOW_DAYS,
  MINUTE_WINDOW_SEC,
  DAY_WINDOW_SEC,
  retryAfterSecFor,
} from "@/lib/billing/timing";

/**
 * The limited actions. A closed set, so adding one forces you to give it limits
 * rather than silently sharing another action's budget.
 */
export type RateBucket =
  | "chat"
  | "chat_import"
  // Character-card import (audit F1): every card import now runs a PLATFORM-paid
  // screen, so an unlimited import endpoint is an unmetered COGS tap. Its own
  // budget — a card import is a different action from a transcript import and
  // must not eat that allowance.
  | "card_import"
  // Multipart image upload (persona avatar, character create/edit, cast card):
  // untrusted bytes in, each one a full sharp decode + up to 10 MB of bytea.
  // Not platform-paid, so it fails open — a DoS brake, not a COGS tap. Its own
  // budget: an avatar save must not eat the card-import allowance.
  | "image_upload"
  | "chat_export"
  | "llm_task"
  | "image_generate"
  | "persona_publish"
  // Community §9 anti-abuse: reactions are the ranking currency and reports are
  // a claim on a moderator's 24 h — both get their own budget so neither can
  // eat the other's (or a paying user's chat allowance).
  | "react"
  | "report"
  | "persona_copy"
  // Chat publishing (slice 4a): publish + post-publish meta edits share one
  // budget — both run the platform-paid publish screen, and the screen cost is
  // what the limit is really bounding.
  | "chat_publish"
  // Character publishing (slice 5a): the most expensive publish on the platform
  // — its screen call is MULTIMODAL (card text + avatar), so it gets its own,
  // tighter budget rather than sharing the chat publisher's.
  | "character_publish"
  // Slice 4b. A fork writes a whole chat (rows scale with the source
  // transcript), so it is bounded much tighter than a comment, which is one
  // small row — but both feed the ranking currency (`fork_count`, thread
  // volume) and so get their own budget rather than sharing one.
  | "fork"
  // Slice 5b. A remix is the fork's character-shaped twin — it writes a lineage
  // and a provenance row, runs no screen, and is the on-ramp that turns readers
  // into creators, so it is bounded generously but not shared with `fork` (they
  // are different loops and must not be able to starve each other).
  | "character_remix"
  // Paid characters. An unlock is a wallet debit behind its own idempotency;
  // the bucket only bounds a client hammering a money endpoint.
  | "character_unlock"
  // Slice 5c. Publishing an image runs no screen (images are judged at
  // generation), so this bounds row growth and gallery spam rather than a
  // platform cost — hence a budget of its own, generous but not shared with the
  // publish actions that DO pay for a screen.
  | "image_publish"
  // Slice 6a. A favorite is exempt from the §9 emailVerified gate (it feeds no
  // ranking currency and notifies nobody), so this bucket is the ONLY brake on
  // it — generous, and its own, so bookmarking can't eat the reaction budget.
  | "favorite"
  | "comment"
  // Promo code redemption: a money-granting endpoint, so the tightest budget
  // here. NOT the guessing defence (code entropy is — see promo-config.ts);
  // this bounds DB/alert load and multi-account farming throughput.
  | "promo_redeem"
  // Creator v2: one tap deals a whole HAND (up to 8 provider calls), and the
  // cards dedupe drops are PLATFORM-paid — so the wallet is not the full cost
  // bound here the way it is for a wand. Its own budget, because a deal is much
  // heavier than one `llm_task` call and must not share that allowance.
  | "creator_deal"
  // Creator v2 slice 3: starting a build (and every FREE retry of a failed
  // section) runs platform-paid stages, and a build that lands nothing is
  // refunded — so, like the dealer, the wallet is not the cost bound here.
  // Separate from `creator_deal`: dealing and building are different taps and
  // one must not eat the other's allowance.
  | "creator_build"
  // Image-flows audit CH-M2: one row per `screen_refused` render. Not a tap
  // brake — a STRIKE counter: a refused render is refunded in full and the
  // platform eats the provider call + the screen, so every probe of the blocked
  // axis was free. `recordRateHit` writes it, `rateHitsToday` reads it, and
  // `generateImage` refuses to start at the day's strike cap.
  | "image_refusal"
  // Discover search (server-side-search migration, Prompt 3): a PUBLIC,
  // read-only endpoint, so the subject is the session user or the hashed IP.
  // A DoS brake on a trigram scan, not a COGS tap — fails open.
  | "discover_search"
  // The studio's community search (Prompt 4): the same trigram scan, signed-in
  // only. Its own budget, so browsing one surface never eats the other's.
  | "studio_community_search"
  // Billing audit F5: the manual memory routes ("Update memory now" + "Build
  // memory from this history"). One budget for both — they run the same forced
  // extraction passes. Fail-open: each pass is metered to the user's wallet,
  // which is gated on a positive balance first.
  | "memory_manual"
  // Private chats: enrol + passphrase change (`/api/privacy/crypto` PUT/PATCH).
  // Each success sends a security email, and PATCH checks a proof of knowledge.
  // The proof is 256 bits, so this is NOT a guessing defence — it bounds email
  // spam and noise. Fail-open: no platform cost behind it.
  | "privacy_crypto"
  // Private chats: "Copy into a normal chat" (`/api/chats/[id]/copy-to-normal`).
  // Each writes a whole transcript as new rows — a write brake. Fail-open.
  | "private_copy_out";

export type RateScope = "minute" | "day";

export type RateResult =
  | { ok: true }
  | { ok: false; scope: RateScope; limit: number; retryAfterSec: number };

export interface RateLimitArgs {
  bucket: RateBucket;
  /** Who/what is limited: a userId, or a HASHED ip (see client-ip.ts). */
  subject: string;
  /** Per-minute allowance. <= 0 disables the minute window. */
  perMin: number;
  /** Per-day allowance. <= 0 disables the day window. */
  perDay: number;
}

/** Record one hit WITHOUT checking — for buckets that count outcomes (a
 *  refusal) rather than attempts. Never throws. */
export async function recordRateHit(bucket: RateBucket, subject: string): Promise<void> {
  try {
    await db.insert(chatRateHit).values({ bucket, userId: subject });
  } catch (err) {
    console.warn(`[rate-limit] record failed for ${bucket} (dropped):`, err);
  }
}

/** Read-only count of this subject's hits inside the day window. A DB error
 *  reads as 0 (fail-open, like `checkRateLimit`). */
export async function rateHitsToday(bucket: RateBucket, subject: string): Promise<number> {
  try {
    const rows = await db
      .select({ n: sql<number>`COUNT(*)::int` })
      .from(chatRateHit)
      .where(
        and(
          eq(chatRateHit.bucket, bucket),
          eq(chatRateHit.userId, subject),
          sql`${chatRateHit.createdAt} > now() - make_interval(days => ${DAY_WINDOW_DAYS})`,
        ),
      );
    return rows[0]?.n ?? 0;
  } catch (err) {
    console.warn(`[rate-limit] count failed for ${bucket} (reading 0):`, err);
    return 0;
  }
}

/** Buckets that fail CLOSED on a DB error: each hit is platform-paid (a
 *  screen, a dealt hand, a build stage) or grants money, so "the limiter is
 *  down" must not read as "no limit". Everything else stays fail-open. */
const FAIL_CLOSED: ReadonlySet<RateBucket> = new Set<RateBucket>([
  "card_import",
  "chat_publish",
  "character_publish",
  "creator_deal",
  "creator_build",
  "image_generate",
  "promo_redeem",
]);

/**
 * Record-and-check one hit. Returns ok:false (naming the window that tripped) when
 * the bucket is exhausted for this subject; otherwise records the hit and returns
 * ok:true. Both limits <= 0 → disabled. A DB error fails OPEN (allow) unless the
 * bucket is in `FAIL_CLOSED`, where it reads as a minute-window trip.
 */
export async function checkRateLimit(args: RateLimitArgs): Promise<RateResult> {
  const { bucket, subject, perMin, perDay } = args;
  const minOn = perMin > 0;
  const dayOn = perDay > 0;
  if (!minOn && !dayOn) return { ok: true };
  try {
    return await db.transaction(async (tx) => {
      // Serialize per (bucket, subject): count + insert are one unit across all
      // instances, so N concurrent checks admit exactly the cap. Released at
      // COMMIT/ROLLBACK. Keyed by both halves — a user's chat budget must not
      // queue behind their image budget.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`rate ${bucket} ${subject}`}, 0))`);
      // Keep the table bounded: drop this subject's rows older than the day window.
      // make_interval(days => 1) is exactly `interval '1 day'` (calendar/DST day),
      // sourced from DAY_WINDOW_DAYS so the prune, the day count, and the day-scope
      // Retry-After all move together.
      await tx
        .delete(chatRateHit)
        .where(
          and(
            eq(chatRateHit.bucket, bucket),
            eq(chatRateHit.userId, subject),
            lt(chatRateHit.createdAt, sql`now() - make_interval(days => ${DAY_WINDOW_DAYS})`)
          )
        );
      const rows = await tx
        .select({
          minute: sql<number>`COUNT(*) FILTER (WHERE created_at > now() - make_interval(mins => ${MINUTE_WINDOW_MINUTES}))::int`,
          day: sql<number>`COUNT(*)::int`,
        })
        .from(chatRateHit)
        .where(and(eq(chatRateHit.bucket, bucket), eq(chatRateHit.userId, subject)));
      const minute = rows[0]?.minute ?? 0;
      const day = rows[0]?.day ?? 0;
      if (minOn && minute >= perMin)
        return { ok: false, scope: "minute", limit: perMin, retryAfterSec: retryAfterSecFor(MINUTE_WINDOW_SEC) };
      if (dayOn && day >= perDay)
        return { ok: false, scope: "day", limit: perDay, retryAfterSec: retryAfterSecFor(DAY_WINDOW_SEC) };
      await tx.insert(chatRateHit).values({ bucket, userId: subject });
      return { ok: true };
    });
  } catch (err) {
    if (FAIL_CLOSED.has(bucket)) {
      console.warn(`[rate-limit] check failed for ${bucket} (DENYING — platform-paid bucket):`, err);
      return { ok: false, scope: "minute", limit: minOn ? perMin : perDay, retryAfterSec: retryAfterSecFor(MINUTE_WINDOW_SEC) };
    }
    console.warn(`[rate-limit] check failed for ${bucket} (allowing):`, err);
    return { ok: true };
  }
}
