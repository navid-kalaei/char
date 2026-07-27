import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { emailVerifiedGate } from "@/lib/community/guards";
import {
  tombstoneOwnPublishedChat,
  updatePublishedChatMeta,
} from "@/lib/community/published-chats";
import { ChatMetaUpdateSchema } from "@/lib/community/validators";
import { checkRateLimit } from "@/lib/rate-limit";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Shared with the publish route (one budget: both pay for the publish screen).
const PER_MIN = numEnv(process.env.CHAR_CHAT_PUBLISH_RATE_PER_MIN, 5);
const PER_DAY = numEnv(process.env.CHAR_CHAT_PUBLISH_RATE_PER_DAY, 50);

/** Edit a live publication's title/description (decision 20). The new text
 *  goes public, so it re-runs the §10.1 screen — publish-class gates apply. */
export const PATCH = withUser(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const { id } = await params;

  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  const parsed = await readJsonBody(req, ChatMetaUpdateSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const rate = await checkRateLimit({
    bucket: "chat_publish",
    subject: userId,
    perMin: PER_MIN,
    perDay: PER_DAY,
  });
  if (!rate.ok) {
    return NextResponse.json(
      { error: `Too many edits — try again in a moment (${rate.scope} limit).`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  let result;
  try {
    result = await updatePublishedChatMeta(userId, id, parsed.data);
  } catch (err) {
    reportError("community.chat.meta-update", err, { userId });
    return NextResponse.json({ error: "Saving failed. Please try again." }, { status: 500 });
  }

  if (!result.ok) {
    switch (result.code) {
      case "not_found":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 404 });
      case "screen_refused":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 422 });
      case "screen_unavailable":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 503 });
      default:
        return assertNever(result.code);
    }
  }
  return NextResponse.json({ ok: true });
});

/** "Delete story" — the author tombstone (§1.3). Owner-scoped inside the
 *  helper; no email-verification gate (removing your own public content must
 *  never be blocked behind verification). */
export const DELETE = withUser(async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const { id } = await params;
  try {
    const removed = await tombstoneOwnPublishedChat(userId, id);
    if (!removed) {
      return NextResponse.json(
        { error: "Publication not found.", code: "not_found" },
        { status: 404 },
      );
    }
  } catch (err) {
    reportError("community.chat.delete", err, { userId });
    return NextResponse.json({ error: "Deleting failed. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
});
