import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { resolveUserRef } from "@/lib/auth/user-refs";
import { refundUnlock } from "@/lib/community/character-unlocks";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; unlockId: string }> };

/**
 * POST — refund & revoke one unlock: the price PAID goes back to the user's
 * wallet (credit, not a card refund) and the unlock stops counting. No body:
 * the amount is the row's own. An unlock id that is not THIS user's is the same
 * 404 as an unknown one. Idempotent — a second call answers `already`.
 */
export const POST = withAdmin(async (_req, ctx: Ctx) => {
  const { id, unlockId } = await ctx.params;
  const userId = await resolveUserRef(decodeURIComponent(id));
  if (!userId) return NextResponse.json({ error: "User not found." }, { status: 404 });
  let outcome;
  try {
    outcome = await refundUnlock(userId, decodeURIComponent(unlockId));
  } catch (err) {
    reportError("admin.unlock.refund", err, { userId });
    return NextResponse.json({ error: "The refund failed. Try again." }, { status: 500 });
  }
  if (outcome === "not_found") return NextResponse.json({ error: "Unlock not found." }, { status: 404 });
  return NextResponse.json({ ok: true, already: outcome === "already" });
});
