import { eq } from "drizzle-orm";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { needsOnboarding } from "@/lib/auth/demographics";
import { spotlightCharacterForEmail } from "@/lib/characters/public-library";
import { sendEmailBestEffort } from "@/lib/email/send";
import { emailCharacter, welcomeEmail } from "@/lib/email/templates";

/**
 * The welcome mail, sent ONCE when onboarding completes — the moment the
 * account is real: 18+ confirmed, @handle claimed. That moment is the same on
 * both signup rails (email, Discord) and in both verification modes, which is
 * why it's not tied to the verification hook (Discord signups never get that
 * mail, and with REQUIRE_EMAIL_VERIFICATION off it isn't a gate anyway).
 *
 * Exactly-once without a marker column: onboarding is two set-once writes —
 * the birthdate (immutability hook in auth.ts) and the handle (`WHERE handle IS
 * NULL` in claimHandle) — so the transition from "needs onboarding" to "done"
 * happens in exactly one request, and only the two routes that perform those
 * writes call this, only after their write succeeded. Whichever runs second
 * sends. `needsOnboarding` is the ONE predicate the gates use, so "done" here
 * means the same thing it means at every layout.
 *
 * ponytail: relies on those two writes staying set-once. If a third completion
 * write ever appears, or a completed user can re-run one of these routes, add a
 * `welcome_sent_at` column and check it here instead.
 *
 * Best-effort throughout: a missing row, a failed catalog read, or a failed
 * send is logged and swallowed — it must never fail the onboarding response.
 */
export async function maybeSendWelcome(userId: string): Promise<void> {
  try {
    const rows = await db
      .select({
        email: user.email,
        name: user.name,
        handle: user.handle,
        birthdate: user.birthdate,
        gender: user.gender,
      })
      .from(user)
      .where(eq(user.id, userId));
    const row = rows[0];
    if (!row || needsOnboarding(row)) return;

    const spotlight = await spotlightCharacterForEmail()
      .then((c) => (c ? emailCharacter(c.name, c.cardId, c.publicId) : null))
      .catch(() => null);
    await sendEmailBestEffort(
      welcomeEmail(row.email, { name: row.name, handle: row.handle }, spotlight),
      "welcome"
    );
  } catch (err) {
    console.warn("[email] welcome failed (swallowed):", err);
  }
}
