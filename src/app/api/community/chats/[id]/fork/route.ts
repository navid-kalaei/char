import { NextResponse } from "next/server";
import { withUser, getSession } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { emailVerifiedGate } from "@/lib/community/guards";
import { forkPublishedChat } from "@/lib/community/forks";
import { characterLockedResponse } from "@/lib/community/character-unlocks";
import { ChatForkSchema } from "@/lib/community/validators";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A fork writes a whole chat (rows scale with the source transcript) and mints a
// character lineage, so it is bounded tighter than a comment. Generous enough for
// someone genuinely branching a story several ways to compare them.
const PER_MIN = numEnv(process.env.CHAR_FORK_RATE_PER_MIN, 10);
const PER_DAY = numEnv(process.env.CHAR_FORK_RATE_PER_DAY, 100);

/**
 * Fork a published chat into a new PRIVATE chat (community §3.2 B3, slice 4b).
 * One route for both entry points — "Fork & continue" sends no `seq`,
 * "Branch from here" sends the frozen branch point.
 *
 * `withUser` is what makes the signed-out case work: a 401 is the signal the
 * public page turns into an in-place sign-in prompt (§8 — no anonymous
 * mutations). `emailVerified` applies because `fork_count` is ranking currency
 * (§9).
 */
export const POST = withUser(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const { id } = await params;

  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  const parsed = await readJsonBody(req, ChatForkSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const rate = await checkRateLimit({ bucket: "fork", subject: userId, perMin: PER_MIN, perDay: PER_DAY });
  if (!rate.ok) {
    return NextResponse.json(
      { error: `Too many forks — try again in a moment (${rate.scope} limit).`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  let result;
  try {
    result = await forkPublishedChat(userId, id, parsed.data.seq ?? null);
  } catch (err) {
    reportError("community.chat.fork", err, { userId });
    return NextResponse.json({ error: "Couldn't start your copy. Please try again." }, { status: 500 });
  }

  if (!result.ok) {
    switch (result.code) {
      case "not_found":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 404 });
      case "character_unavailable":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 422 });
      case "bad_branch_point":
        return NextResponse.json({ error: result.message, code: result.code }, { status: 400 });
      case "locked":
        return characterLockedResponse(result.characterPublicId, result.price);
      default:
        return assertNever(result);
    }
  }

  // §9 funnel event (server-side sink), same entity contract as entity_viewed /
  // published — so views → forks → published forks aggregate on one key. The
  // entity is the SOURCE story (what was forked), not the new private chat.
  const session = await getSession();
  void recordEvent({
    userId,
    name: "fork_created",
    props: {
      entity_kind: "chat",
      entity_id: id,
      entity_name: "",
      creator_handle: session?.user?.handle ?? null,
      carried_messages: result.carriedMessages,
      branched: parsed.data.seq !== undefined,
    },
  });

  return NextResponse.json({
    chatId: result.chatId,
    url: result.url,
    carriedMessages: result.carriedMessages,
  });
});
