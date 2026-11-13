import { NextResponse } from "next/server";
import { withUser, getSession } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { emailVerifiedGate } from "@/lib/community/guards";
import { publishCharacter } from "@/lib/community/published-characters";
import { mayPriceCharacters } from "@/lib/community/character-unlocks";
import { CharacterPublishSchema } from "@/lib/community/validators";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Knobs, not constants (the chat_publish posture): every call pays for a
// MULTIMODAL platform-side screen — the priciest publish we run — so the
// defaults are the tightest of any publish action.
const PER_MIN = numEnv(process.env.CHAR_CHARACTER_PUBLISH_RATE_PER_MIN, 3);
const PER_DAY = numEnv(process.env.CHAR_CHARACTER_PUBLISH_RATE_PER_DAY, 30);

/**
 * Publish (or publish a new version of) one of the caller's own characters —
 * community §3.1, slice 5a.
 *
 * A POST to the COLLECTION, with the private character named in the body
 * (§10 A1/A5, §14.3): publishing creates a published row, which is what a POST
 * to a collection means. It used to be `POST /api/community/characters/[id]/publish`
 * — a private LINEAGE id riding a community path, addressing a resource that did
 * not exist yet. Chats and images already published this way; now all four
 * publishable kinds share one shape, and the admin door mirrors it under
 * `/api/admin/community/…` instead of being a differently-shaped twin.
 *
 * `characterRef` is the character's humane SHORT ref (§10 A2); the publish pins
 * whatever card that lineage currently resolves to. Identity comes from the
 * session, and every gate — ownership, §10.2 avatar provenance, the §10.1 screen
 * — is re-derived server-side.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  // Strictly parsed: the studio opt-in is the ONE client-authored field; an
  // unexpected payload is a 400, never something a future field could
  // silently start honouring.
  const parsed = await readJsonBody(req, CharacterPublishSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  // A price is honoured only from someone who may set one. Refused loudly, not
  // dropped: a client that sent a price and got a free publication was lied to.
  const session = await getSession();
  if (parsed.data.priceMicro !== undefined && !mayPriceCharacters(session?.user)) {
    return NextResponse.json(
      { error: "You can't set a price on a character.", code: "price_forbidden" },
      { status: 403 },
    );
  }

  const rate = await checkRateLimit({
    bucket: "character_publish",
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

  const resolved = await resolveLineageRef(userId, parsed.data.characterRef);
  // A foreign or unknown ref is the SAME 404 (A10) — and it is the store's
  // userId scoping that makes it so, not a check here.
  if (!resolved) {
    return NextResponse.json({ error: "Character not found.", code: "not_found" }, { status: 404 });
  }
  const lineageId = resolved.id;
  let result;
  try {
    // avatarGate: TRUE — this is the user-facing door (§10.2). The admin
    // curation door is the only one that waives it.
    result = await publishCharacter(userId, lineageId, {
      avatarGate: true,
      allowImageGeneration: parsed.data.allowImageGeneration,
      priceMicro: parsed.data.priceMicro,
    });
  } catch (err) {
    reportError("community.character.publish", err, { userId });
    return NextResponse.json({ error: "Publishing failed. Please try again." }, { status: 500 });
  }

  if (!result.ok) {
    switch (result.code) {
      case "not_found":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 404 });
      case "avatar_not_generated":
      case "already_public":
      case "screen_refused":
      case "paid_source":
      case "price_refused":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 422 });
      // H2 (slice 5b): a refusal the modal RESOLVES in place, so it carries
      // the original to compare against (edit it, or give it a new portrait).
      case "remix_not_distinct":
        return NextResponse.json(
          { error: result.message, code: result.code, distinctness: result.distinctness },
          { status: 422 },
        );
      case "removed":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 409 });
      case "screen_unavailable":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 503 });
      default:
        return assertNever(result.code);
    }
  }

  // Nothing to publish: the card is already the live snapshot. A success for
  // the core (the character IS public at that version), but the user tapped
  // "Publish update…" and was promised a version N — say so rather than close
  // the modal on a no-op. The admin's idempotent sync door reports success.
  if (!result.changed) {
    return NextResponse.json(
      {
        error: `${result.name} is already public at v${result.seq} — edit the character first to publish an update.`,
        code: "no_changes",
      },
      { status: 409 },
    );
  }

  // §9 funnel event (server-side sink) — the same entity property contract as
  // entity_viewed, so publishes and views aggregate on one key.
  void recordEvent({
    userId,
    name: "published",
    props: {
      entity_kind: "character",
      entity_id: result.publicId,
      entity_name: result.name,
      creator_handle: session?.user?.handle ?? null,
    },
  });

  return NextResponse.json({ publicId: result.publicId, seq: result.seq, url: result.url });
});
