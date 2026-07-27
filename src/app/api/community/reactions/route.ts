import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { emailVerifiedGate } from "@/lib/community/guards";
import { ReactionToggleSchema } from "@/lib/community/validators";
import { readReactions, toggleReaction } from "@/lib/community/reactions";
import { publicTargetExists } from "@/lib/community/targets";
import { checkRateLimit } from "@/lib/rate-limit";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Toggle one reaction (community §4, slice 3b). POST is a TOGGLE, not an "add":
 * the same call reacts and un-reacts, matching the wireframe's "tap again to
 * remove" and keeping the one-per-emoji-per-user rule in the primary key rather
 * than in two divergent endpoints.
 *
 * Gates, in order:
 *   `withUser`   — logged-out gets a 401, which is what makes the client show
 *                  the sign-in prompt in place (§8: no anonymous mutations).
 *   emailVerified — §9: reactions are ranking currency, so unverified accounts
 *                  can browse but not feed it.
 *   rate limit   — a react is cheap, so the bucket is generous; it exists to
 *                  stop scripted count inflation, not to pace a human.
 *   target check — the target must be a live public item, or the row would point
 *                  at nothing (and a fabricated id would grow phantom counts).
 */
const PER_MIN = numEnv(process.env.CHAR_REACT_RATE_PER_MIN, 60);
const PER_DAY = numEnv(process.env.CHAR_REACT_RATE_PER_DAY, 2000);

export const POST = withUser(async (req, _ctx, userId) => {
  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  const parsed = await readJsonBody(req, ReactionToggleSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { targetKind, targetId, emoji } = parsed.data;

  const rate = await checkRateLimit({ bucket: "react", subject: userId, perMin: PER_MIN, perDay: PER_DAY });
  if (!rate.ok) {
    return NextResponse.json(
      { error: `Slow down a moment (${rate.scope} limit).`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  if (!(await publicTargetExists(targetKind, targetId))) {
    return NextResponse.json({ error: "That content isn't available.", code: "not_found" }, { status: 404 });
  }

  try {
    const state = await toggleReaction(userId, { kind: targetKind, id: targetId }, emoji);
    return NextResponse.json({ counts: state.counts, mine: state.mine });
  } catch (err) {
    reportError("community.reaction.toggle", err, { userId, targetKind });
    return NextResponse.json({ error: "Couldn't save your reaction. Try again." }, { status: 500 });
  }
});

/**
 * Re-read one target's state. The page server-renders the initial counts, so
 * this exists for the client's post-sign-in refresh — and it stays `withUser`
 * (rule: every API route is wrapped) because the only caller is a signed-in
 * viewer; logged-out visitors read counts from the server-rendered page.
 */
export const GET = withUser(async (req, _ctx, userId) => {
  const url = new URL(req.url);
  const parsed = ReactionToggleSchema.omit({ emoji: true }).safeParse({
    targetKind: url.searchParams.get("targetKind"),
    targetId: url.searchParams.get("targetId"),
  });
  if (!parsed.success) return NextResponse.json({ error: "Bad target." }, { status: 400 });
  const state = await readReactions(
    { kind: parsed.data.targetKind, id: parsed.data.targetId },
    userId,
  );
  return NextResponse.json(state);
});
