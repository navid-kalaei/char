import { NextResponse } from "next/server";
import { withUser, getSession } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { emailVerifiedGate } from "@/lib/community/guards";
import { remixCharacter } from "@/lib/community/remix";
import { RemixSchema } from "@/lib/community/validators";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The fork posture (a remix is the character-shaped fork): cheap for the
// platform — no screen, no model call, one lineage + one row — but it is a
// derived-content action, so it stays bounded rather than unbounded.
const PER_MIN = numEnv(process.env.CHAR_REMIX_RATE_PER_MIN, 10);
const PER_DAY = numEnv(process.env.CHAR_REMIX_RATE_PER_DAY, 100);

/**
 * Remix a public character into the caller's own library (community §3.1, H1 —
 * slice 5b). The body names the ORIGINAL's public id; everything else — which
 * version is pinned, which bytes are copied, who owns the result — is derived
 * server-side from the session and the live catalog.
 *
 * §9 gates it like every other derived-content mutation: `emailVerified` +
 * a rate bucket. Publishing the result is a separate, later act.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  const parsed = await readJsonBody(req, RemixSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const rate = await checkRateLimit({
    bucket: "character_remix",
    subject: userId,
    perMin: PER_MIN,
    perDay: PER_DAY,
  });
  if (!rate.ok) {
    return NextResponse.json(
      {
        error: `Too many remixes — try again in a moment (${rate.scope} limit).`,
        code: "rate_limited",
      },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  let result;
  try {
    result = await remixCharacter(userId, parsed.data.publicId);
  } catch (err) {
    reportError("community.character.remix", err, { userId });
    return NextResponse.json({ error: "Couldn't create your copy. Try again." }, { status: 500 });
  }

  if (!result.ok) {
    switch (result.code) {
      case "not_found":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 404 });
      default:
        return assertNever(result.code);
    }
  }

  // §9 funnel event (server-side sink), on the same entity property contract as
  // entity_viewed — the entity is the ORIGINAL, since "how often does this get
  // remixed" is the question the loop is measured by. The remix's own publish
  // fires its own `published` event later.
  const session = await getSession();
  void recordEvent({
    userId,
    name: "remix_created",
    props: {
      entity_kind: "character",
      entity_id: parsed.data.publicId,
      entity_name: result.name,
      creator_handle: session?.user?.handle ?? null,
    },
  });

  return NextResponse.json(result);
});
