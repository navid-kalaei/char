import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { requireUserIdApi, Unauthorized } from "@/lib/auth/current-user";
import { isValidGender, validateBirthdate } from "@/lib/auth/demographics";
import { publicErrorMessage } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Saves the user's self-reported demographics (birthdate + gender) collected at
 * /onboarding. Writes go through Better Auth's updateUser, which targets the
 * caller's OWN session-derived user — the client never names a userId, so this
 * can't write to anyone else's record (same invariant as the rest of the app).
 *
 * We validate server-side regardless of the browser: birthdate must be a real
 * past date with age in [MIN_AGE, MAX_AGE], gender must be one of the known
 * values. The 18+ floor is enforced here, not just hinted in the UI.
 */
export async function POST(req: Request) {
  try {
    await requireUserIdApi();
  } catch (err) {
    if (err instanceof Unauthorized) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    throw err;
  }

  let body: { birthdate?: unknown; gender?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const check = validateBirthdate(body.birthdate);
  if (!check.ok) {
    return NextResponse.json({ error: check.error }, { status: 400 });
  }
  if (!isValidGender(body.gender)) {
    return NextResponse.json({ error: "Select an option for gender." }, { status: 400 });
  }

  try {
    await auth.api.updateUser({
      body: { birthdate: check.birthdate, gender: body.gender },
      headers: headers(),
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = publicErrorMessage(err, "Couldn't save. Try again.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
