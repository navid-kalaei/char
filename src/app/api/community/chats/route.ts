import { NextResponse } from "next/server";
import { withUser, getSession } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { emailVerifiedGate } from "@/lib/community/guards";
import { publishChat } from "@/lib/community/published-chats";
import { ChatPublishSchema } from "@/lib/community/validators";
import { publishedChatUrl } from "@/lib/community/urls";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";
import { CIPHERTEXT_IN_PROMPT_CODE, containsCiphertext, PublishTranscriptSchema } from "@/lib/chat/private-chat";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Knobs, not constants (persona_publish posture): publishing is a deliberate
// act and every call pays for the platform-side screen, so defaults are tight.
const PER_MIN = numEnv(process.env.CHAR_CHAT_PUBLISH_RATE_PER_MIN, 5);
const PER_DAY = numEnv(process.env.CHAR_CHAT_PUBLISH_RATE_PER_DAY, 50);

// `transcript`: a PRIVATE chat publishes the copy the browser decrypted
// (§11.3) — required for a private source, refused for a normal one.
const PublishBodySchema = ChatPublishSchema.extend({ transcript: PublishTranscriptSchema.optional() });

/** Publish one chat (community §3.2). Identity from the session; everything
 *  else — gates, frozen transcript, persona pin — re-derived server-side. */
export const POST = withUser(async (req, _ctx, userId) => {
  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  const parsed = await readJsonBody(req, PublishBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  // The browser must decrypt first: ciphertext never goes public (or to the screen).
  if (parsed.data.transcript && containsCiphertext(parsed.data.transcript.map((m) => m.content))) {
    return NextResponse.json(
      { error: "The transcript still holds encrypted text.", code: CIPHERTEXT_IN_PROMPT_CODE },
      { status: 400 },
    );
  }

  const rate = await checkRateLimit({
    bucket: "chat_publish",
    subject: userId,
    perMin: PER_MIN,
    perDay: PER_DAY,
  });
  if (!rate.ok) {
    return NextResponse.json(
      { error: `Too many publishes — try again in a moment (${rate.scope} limit).`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  let result;
  try {
    result = await publishChat(userId, parsed.data.chatId, {
      title: parsed.data.title,
      description: parsed.data.description,
      anonymous: parsed.data.anonymous,
      ...(parsed.data.publishCharacter ? { publishCharacter: parsed.data.publishCharacter } : {}),
      ...(parsed.data.transcript ? { transcript: parsed.data.transcript } : {}),
    });
  } catch (err) {
    reportError("community.chat.publish", err, { userId });
    return NextResponse.json({ error: "Publishing failed. Please try again." }, { status: 500 });
  }

  if (!result.ok) {
    switch (result.code) {
      case "transcript_required":
      case "transcript_refused":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 400 });
      case "not_found":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 404 });
      case "empty_chat":
      case "character_not_public":
      case "transcript_too_long":
      case "screen_refused":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 422 });
      case "character_publish_failed":
        // The character half refused; nothing was written for the chat. The
        // inner code (and the H2 material when present) travels so the modal
        // can open the avatar / distinctness step instead of a dead error.
        return NextResponse.json(
          {
            error: result.message,
            code: result.code,
            inner: result.inner,
            ...(result.distinctness ? { distinctness: result.distinctness } : {}),
          },
          { status: result.inner === "screen_unavailable" ? 503 : 422 },
        );
      case "already_published":
      case "removed":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 409 });
      case "screen_unavailable":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 503 });
      default:
        return assertNever(result);
    }
  }

  // §9 funnel event (server-side sink) — same entity property contract as
  // entity_viewed, so publishes and views aggregate on one key. An anonymous
  // publish still logs the publisher here: anonymity is public-facing only
  // (ToS §5), and product analytics are not a public surface.
  const session = await getSession();
  void recordEvent({
    userId,
    name: "published",
    props: {
      entity_kind: "chat",
      entity_id: result.publicId,
      entity_name: result.title,
      creator_handle: session?.user?.handle ?? null,
    },
  });

  return NextResponse.json({
    publicId: result.publicId,
    url: publishedChatUrl(result.publicId, result.title),
  });
});
