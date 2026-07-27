import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { emailVerifiedGate } from "@/lib/community/guards";
import { createComment } from "@/lib/community/comments";
import { CommentCreateSchema } from "@/lib/community/validators";
import { checkRateLimit } from "@/lib/rate-limit";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// One small row per call, so the budget is generous — it exists to stop scripted
// thread-flooding, not to pace a human in a conversation.
const PER_MIN = numEnv(process.env.CHAR_COMMENT_RATE_PER_MIN, 15);
const PER_DAY = numEnv(process.env.CHAR_COMMENT_RATE_PER_DAY, 300);

/**
 * Post a comment or a reply (community §4, slice 4b). Gates in order:
 *
 *   `withUser`    — 401 is what makes the page show the in-place sign-in prompt.
 *   emailVerified — §9: comments are community mutations.
 *   rate limit    — own bucket, so commenting can't eat a paying user's chat
 *                   allowance (or the react budget).
 *   zod           — kind is a closed union; the body cap is COMMENT_BODY_MAX.
 *   createComment — target must be live public; a reply's parent must be a live
 *                   ROOT on the SAME target (the one-level rule, server-side).
 *
 * Comments are deliberately NOT screened (§10.1) — high volume, small blast
 * radius, report-driven via the `comment` report target kind.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  const parsed = await readJsonBody(req, CommentCreateSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const rate = await checkRateLimit({ bucket: "comment", subject: userId, perMin: PER_MIN, perDay: PER_DAY });
  if (!rate.ok) {
    return NextResponse.json(
      { error: `Slow down a moment (${rate.scope} limit).`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  let result;
  try {
    result = await createComment(userId, parsed.data);
  } catch (err) {
    reportError("community.comment.create", err, { userId, targetKind: parsed.data.targetKind });
    return NextResponse.json({ error: "Couldn't post your comment. Try again." }, { status: 500 });
  }

  if (!result.ok) {
    switch (result.code) {
      case "not_found":
      case "parent_not_found":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 404 });
      case "too_deep":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 422 });
      default:
        return assertNever(result.code);
    }
  }
  return NextResponse.json({ id: result.id });
});
