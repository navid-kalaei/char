import { NextResponse } from "next/server";
import { z } from "zod";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { auth } from "@/lib/auth/auth";
import { withUser } from "@/lib/auth/current-user";
import { maybeSendWelcome } from "@/lib/auth/welcome-email";
import { ensureSignupGrant } from "@/lib/billing/promo/signup-grant";
import { readJsonBody } from "@/lib/validation";
import { isValidGender, validateBirthdate } from "@/lib/auth/demographics";
import { publicErrorMessage } from "@/lib/inference/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Saves the user's self-reported demographics (birthdate + gender) collected at
 * /onboarding. Writes go through Better Auth's updateUser, which targets the
 * caller's OWN session-derived user — the client never names a userId, so this
 * can't write to anyone else's record (same invariant as the rest of the app).
 *
 * We validate server-side regardless of the browser: birthdate must be a real
 * past date with age in [18, MAX_AGE] (Char is an 18+-only platform), gender
 * must be one of the known values. validateBirthdate enforces the 18+ floor
 * here AND — via the field validator in auth.ts — on the generic Better Auth
 * update-user endpoint, so there is no write path around it.
 */
const BodySchema = z.object({ birthdate: z.unknown(), gender: z.unknown() });

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  const check = validateBirthdate(body.birthdate);
  if (!check.ok) {
    return NextResponse.json({ error: check.error }, { status: 400 });
  }
  if (!isValidGender(body.gender)) {
    return NextResponse.json({ error: "Select an option for gender." }, { status: 400 });
  }

  // The welcome fires on the TRANSITION into "onboarded", so it needs to know
  // whether this write is the first birthdate or a re-post of the same one
  // (the immutability hook lets an identical value through). One indexed read
  // off the session cookie's stale cache, not on it.
  const before = await db
    .select({ birthdate: user.birthdate })
    .from(user)
    .where(eq(user.id, userId));
  const firstDemographics = !before[0]?.birthdate;

  try {
    await auth.api.updateUser({
      body: { birthdate: check.birthdate, gender: body.gender },
      headers: await headers(),
    });
    // Sends only if the handle is already claimed (else the claim route will);
    // fire-and-forget so the mail never delays the gate opening.
    if (firstDemographics) void maybeSendWelcome(userId);
    // Awaited (never throws) so the credit is there when the user lands; a
    // no-op unless the handle is claimed and the email verified too.
    await ensureSignupGrant(userId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = publicErrorMessage(err, "Couldn't save. Try again.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
});
