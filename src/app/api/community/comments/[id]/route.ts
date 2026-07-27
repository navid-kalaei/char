import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { deleteOwnComment } from "@/lib/community/comments";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Delete your own comment — a tombstone, not a row delete (§1.3): the
 * placeholder keeps the slot so replies underneath keep their anchor, and the
 * body stops being served. Owner-scoped inside the helper (a foreign or unknown
 * id is the SAME 404), and deliberately NOT behind `emailVerifiedGate`: removing
 * your own content must never be blocked behind verification (same posture as
 * DELETE on a published chat).
 */
export const DELETE = withUser(async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const { id } = await params;
  try {
    const removed = await deleteOwnComment(userId, id);
    if (!removed) {
      return NextResponse.json({ error: "Comment not found.", code: "not_found" }, { status: 404 });
    }
  } catch (err) {
    reportError("community.comment.delete", err, { userId });
    return NextResponse.json({ error: "Deleting failed. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
});
