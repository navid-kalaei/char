// One-per-PERSON promo identity (billing audit F7, Part B). Codes, the studio
// free-first grant and first-top-up bonuses used to key on userId, so deleting
// the account and signing up again earned them again. They now key on a keyed
// hash of the person's normalized VERIFIED email, stored in
// promo_redemption.dedupe_key — a row that survives account deletion (it is on
// the erasure "survives" list as a financial record), so the existing
// (campaign_id, dedupe_key) unique index enforces "once per person" with no new
// table and no new erasure door.
//
// HMAC, not a bare hash: an email is low-entropy, so a plain SHA-256 reverses
// by dictionary. The key is derived from BETTER_AUTH_SECRET (already required
// by check-env in every environment), so there is no new secret to manage.
// ponytail: rotating BETTER_AUTH_SECRET re-keys every identity, so each person
// can claim each live once-per-person campaign one more time. Pin a dedicated
// CHAR_PROMO_IDENTITY_KEY if that secret is ever rotated on a schedule.
//
// What this does NOT stop: a genuinely new mailbox per account. Normalization
// only folds the aliases one mailbox already has (Gmail dots, `+tags`).

import { createHmac, hkdfSync } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/index";

const HKDF_INFO = "char:promo-identity:v1";
const EMAIL_KEY_PREFIX = "email:";

/** Fold the aliases one mailbox already has: case, whitespace, `+tag` on every
 * domain, and for Gmail the dots and the googlemail.com alias. null = not an
 * address. Pure. */
export function normalizePromoEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return null;
  let local = email.slice(0, at);
  let domain = email.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus !== -1) local = local.slice(0, plus);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replaceAll(".", "");
  return local ? `${local}@${domain}` : null;
}

let derivedKey: Buffer | null = null;
function identityKey(): Buffer {
  if (derivedKey) return derivedKey;
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("promo identity needs BETTER_AUTH_SECRET");
  derivedKey = Buffer.from(hkdfSync("sha256", secret, "", HKDF_INFO, 32));
  return derivedKey;
}

/** `email:<hmac hex>` for an already-normalized address. */
export function promoIdentityKey(normalizedEmail: string): string {
  return EMAIL_KEY_PREFIX + createHmac("sha256", identityKey()).update(normalizedEmail).digest("hex");
}

const UserRowSchema = z.object({ email: z.string().nullable(), verified: z.boolean().nullable() });

export interface PromoDedupeKeys {
  /** What a new once-per-person grant is keyed on. */
  key: string;
  /** The pre-F7 key (userId) — still checked so a grant issued before this
   *  shipped keeps blocking the same account. */
  legacy: string;
}

/**
 * The dedupe keys for a once-per-person grant to `userId` (the caller's
 * verified session id — never a body value). An unverified address falls back
 * to the userId: anyone can sign up unverified with someone else's address,
 * and keying on it would let them spend that person's one claim. Where email
 * verification is required, an unverified user cannot sign in at all.
 */
export async function promoDedupeKeys(userId: string): Promise<PromoDedupeKeys> {
  const { rows } = await db.execute(
    sql`SELECT email, "emailVerified" AS verified FROM "user" WHERE id = ${userId}`
  );
  const parsed = UserRowSchema.safeParse(rows[0]);
  const email = parsed.success && parsed.data.verified && parsed.data.email
    ? normalizePromoEmail(parsed.data.email)
    : null;
  return { key: email ? promoIdentityKey(email) : userId, legacy: userId };
}
