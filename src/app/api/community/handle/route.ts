import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { expireSessionCookieCache } from "@/lib/auth/session-cache";
import { maybeSendWelcome } from "@/lib/auth/welcome-email";
import { ensureSignupGrant } from "@/lib/billing/promo/signup-grant";
import { readJsonBody } from "@/lib/validation";
import { reportError } from "@/lib/report-error";
import { claimHandle, takenHandles } from "@/lib/community/handles";
import {
  checkHandle,
  DisplayNameSchema,
  handleSuggestions,
  type HandleAvailability,
} from "@/lib/community/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The permanent @handle: availability check (GET) + the single claim path (POST).
 *
 * Identity is the session's, always — the body names no userId, so one user can
 * never claim on another's behalf (`withUser` supplies the verified id).
 * Syntax/reserved words come from the shared client-safe schema
 * (`lib/community/validators.ts`), uniqueness + set-once from the DB
 * (`lib/community/handles.ts`). See architecture.md §2.
 *
 * ponytail: no rate limit. The claim is set-once at the DB level so it can't be
 * replayed, and the check is one indexed lookup by an authenticated user over data
 * that is public by design (handles ARE public profile URLs). Add the
 * `src/lib/rate-limit.ts` seam to the GET if enumeration ever shows up in logs.
 * `emailVerified` is NOT required here either — unlike the community mutations of
 * §9, this is an onboarding gate step, and gating it would lock an unverified
 * account out of the whole app rather than out of publishing.
 */

const HANDLE_MAX_SUGGESTIONS = 3;

/** Same shape either way — declared once, in the client-safe validators module. */
type CheckResponse = HandleAvailability;

/**
 * No try/catch here, deliberately: a DB failure on a read-only check should
 * propagate so `onRequestError` (= `Sentry.captureRequestError`, wired in
 * `src/instrumentation.ts`) reports it to GlitchTip WITH the request context, and
 * the form's own catch already degrades to "Couldn't check that handle." Catching
 * it here would only strip that context — and re-reporting by hand on top of the
 * framework hook would double-count the same failure. The POST below *does* catch,
 * because a failed mutation needs a clean JSON error for the client and is worth
 * tagging with the user id.
 */
export const GET = withUser(async (req) => {
  const raw = new URL(req.url).searchParams.get("handle") ?? "";
  const check = checkHandle(raw);
  // Syntax + reserved words are decided in-process, so a malformed handle costs
  // no query at all.
  if (!check.ok) {
    return NextResponse.json<CheckResponse>({ available: false, error: check.error });
  }

  // ONE query for the whole answer: the handle asked about plus the fallbacks we
  // would suggest if it's gone. Checking the target first and the suggestions in
  // a second round trip doubled the latency of the *common* path (a popular
  // handle is taken) for no benefit — same index, same single scan either way.
  const suggestions = handleSuggestions(check.handle);
  const taken = await takenHandles([check.handle, ...suggestions]);

  if (!taken.has(check.handle)) {
    return NextResponse.json<CheckResponse>({ available: true });
  }
  return NextResponse.json<CheckResponse>({
    available: false,
    error: `@${check.handle} is taken.`,
    suggestions: suggestions.filter((s) => !taken.has(s)).slice(0, HANDLE_MAX_SUGGESTIONS),
  });
});

// Typed only (`unknown` payloads validated below) so the domain rejections carry
// their own single-sourced sentences instead of zod's "handle: …" prefixing.
const ClaimSchema = z.object({
  handle: z.unknown(),
  displayName: z.unknown().optional(),
});

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, ClaimSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const check = checkHandle(parsed.data.handle);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 });

  // Blank/absent display name = keep the account's current `user.name` untouched.
  let displayName: string | undefined;
  const rawName = parsed.data.displayName;
  if (typeof rawName === "string" && rawName.trim() !== "") {
    const name = DisplayNameSchema.safeParse(rawName);
    if (!name.success) {
      return NextResponse.json(
        { error: name.error.issues[0]?.message ?? "Invalid display name." },
        { status: 400 }
      );
    }
    displayName = name.data;
  }

  let result;
  try {
    result = await claimHandle(userId, check.handle, displayName);
  } catch (err) {
    reportError("community.handle.claim", err, { userId });
    return NextResponse.json({ error: "Couldn't claim that handle. Try again." }, { status: 500 });
  }

  if (!result.ok) {
    // Both are 409s: the handle is spoken for, or this account already has one.
    const error =
      result.reason === "taken"
        ? `@${check.handle} is taken.`
        : "Your handle is already set and can't be changed.";
    return NextResponse.json({ error, reason: result.reason }, { status: 409 });
  }

  // A successful claim is set-once, so this is the transition into "onboarded"
  // whenever demographics were already saved; the mail is fire-and-forget and
  // checks that itself.
  void maybeSendWelcome(userId);
  // Same transition, same no-op-unless-due rule (signup-grant.ts); never throws.
  await ensureSignupGrant(userId);

  const res = NextResponse.json({ handle: result.handle });
  // THE GOTCHA: session.cookieCache (auth.ts, 5 min) still holds the pre-claim
  // user, and needsOnboarding() reads handle off session.user — so without this
  // the gate keeps bouncing the user back to /onboarding for up to five minutes.
  await expireSessionCookieCache(res);
  return res;
});
