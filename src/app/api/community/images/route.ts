import { NextResponse } from "next/server";
import { withUser, getSession } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { emailVerifiedGate } from "@/lib/community/guards";
import { publishImage } from "@/lib/community/published-images";
import { ImagePublishSchema } from "@/lib/community/validators";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Knobs, not constants (§9). Looser than the publish actions that pay for a
// screen — this one costs a row — but bounded: a gallery is a curated shelf and
// dumping fifty images onto someone else's character page is the abuse shape.
const PER_MIN = numEnv(process.env.CHAR_IMAGE_PUBLISH_RATE_PER_MIN, 6);
const PER_DAY = numEnv(process.env.CHAR_IMAGE_PUBLISH_RATE_PER_DAY, 60);

/**
 * Publish one generated image to its character's gallery (community §3.3, slice
 * 5c). Identity comes from the session; the image must be the caller's own and
 * its character must be public — both re-derived server-side, so a client can
 * neither name a target page nor publish someone else's bytes (§10.2 provenance
 * is inherent: the only publishable thing is a `generated_image` row they own).
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  const parsed = await readJsonBody(req, ImagePublishSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const rate = await checkRateLimit({
    bucket: "image_publish",
    subject: userId,
    perMin: PER_MIN,
    perDay: PER_DAY,
  });
  if (!rate.ok) {
    return NextResponse.json(
      {
        error: `Too many publishes — try again in a moment (${rate.scope} limit).`,
        code: "rate_limited",
      },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  let result;
  try {
    result = await publishImage(userId, parsed.data.imageRef);
  } catch (err) {
    reportError("community.image.publish", err, { userId });
    return NextResponse.json({ error: "Publishing failed. Please try again." }, { status: 500 });
  }

  if (!result.ok) {
    switch (result.code) {
      case "not_found":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 404 });
      case "character_not_public":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 422 });
      case "images_not_allowed":
        // A policy refusal on a valid target — the creator's opt-in is off.
        return NextResponse.json({ error: result.message, code: result.code }, { status: 403 });
      case "already_published":
      case "removed":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 409 });
      default:
        return assertNever(result.code);
    }
  }

  // §9 funnel event, same entity contract as entity_viewed. The entity NAME is
  // the character the image landed on — an image has no name of its own, and the
  // character is what the funnel aggregates by.
  const session = await getSession();
  void recordEvent({
    userId,
    name: "published",
    props: {
      entity_kind: "image",
      entity_id: result.publicId,
      entity_name: result.characterPublicId,
      creator_handle: session?.user?.handle ?? null,
    },
  });

  return NextResponse.json({ publicId: result.publicId, url: result.url });
});
