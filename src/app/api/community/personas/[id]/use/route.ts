import { NextResponse } from "next/server";
import { withUser, getSession } from "@/lib/auth/current-user";
import { emailVerifiedGate } from "@/lib/community/guards";
import { copyPublishedPersona } from "@/lib/community/persona-copies";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * "Use this persona" — copy a published persona into the caller's own personas
 * (community §3.4, wireframe §03). Idempotent by provenance: a second tap
 * returns the copy the user already has (`alreadyHad: true`) so the client can
 * flip to "In your personas · Open" instead of minting a duplicate.
 *
 * `emailVerified` applies (§9): a copy is a fork-shaped action and feeds the
 * same abuse surface as the rest of the community mutations.
 */
const PER_MIN = numEnv(process.env.CHAR_PERSONA_COPY_RATE_PER_MIN, 20);
const PER_DAY = numEnv(process.env.CHAR_PERSONA_COPY_RATE_PER_DAY, 200);

export const POST = withUser(
  async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  // The persona being adopted is IDENTITY, so it names itself in the path
  // (§10 A1) — it used to ride a `{publicId}` body field on a flat
  // `/api/community/personas/use`. `[id]` is the PUBLISHED persona's public id.
  const publicId = decodeURIComponent((await params).id);

  const rate = await checkRateLimit({
    bucket: "persona_copy",
    subject: userId,
    perMin: PER_MIN,
    perDay: PER_DAY,
  });
  if (!rate.ok) {
    return NextResponse.json(
      { error: `Slow down a moment (${rate.scope} limit).`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  let result;
  try {
    result = await copyPublishedPersona(userId, publicId);
  } catch (err) {
    reportError("community.persona.copy", err, { userId });
    return NextResponse.json({ error: "Couldn't add that persona. Try again." }, { status: 500 });
  }

  if (!result.ok) {
    // Removed, never published, or a garbage id — all the same miss.
    return NextResponse.json({ error: "That persona isn't available.", code: result.code }, { status: 404 });
  }

  // Only a REAL copy is a funnel event; re-taps aren't new adoption.
  if (!result.alreadyHad) {
    const session = await getSession();
    void recordEvent({
      userId,
      name: "persona_copied",
      props: {
        entity_kind: "persona",
        entity_id: publicId,
        entity_name: result.name,
        creator_handle: session?.user?.handle ?? null,
        seq: result.seq,
      },
    });
  }

  return NextResponse.json({
    personaRef: result.personaRef,
    seq: result.seq,
    alreadyHad: result.alreadyHad,
  });
},
);
