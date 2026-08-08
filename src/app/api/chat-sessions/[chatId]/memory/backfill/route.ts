import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { estimateBackfill, resumeBackfill, startBackfill } from "@/lib/memory/memory-backfill";
import { readJobsForChat } from "@/lib/memory/memory-jobs";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ chatId: string }>;
}

/**
 * "Build memory from this history" — the opt-in backfill for an imported chat, whose
 * history is deliberately left unprocessed so importing it can't silently bill the
 * user (see createImportedChat).
 *
 * GET  → the quote: how many messages, and roughly what it will cost. Writes nothing.
 * POST → rewind the metered pointers and QUEUE the work. The user has seen the number
 *        and confirmed.
 *
 * Identity is the session's userId (withUser) and every loader re-resolves the chat
 * under it, so neither verb can reach another user's chat. No request body on POST —
 * the chat id is in the path and there is nothing else to validate.
 */
export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const chatId = decodeURIComponent((await params).chatId);
  const estimate = await estimateBackfill(userId, chatId);
  if (!estimate) return NextResponse.json({ error: "Chat not found" }, { status: 404 });
  const jobs = await readJobsForChat(userId, chatId);
  return NextResponse.json({ estimate, jobs });
});

export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const chatId = decodeURIComponent((await params).chatId);
  // `?resume=1` — the retry after a parked failure: re-enqueue WITHOUT the
  // rollback+rewind, so the build continues from the pointer and bills only the
  // remainder. A plain POST stays the full (re)build. Query flag, not a body —
  // there is still nothing to validate beyond a boolean.
  const resume = new URL(req.url).searchParams.get("resume") === "1";
  const outcome = resume ? await resumeBackfill(userId, chatId) : await startBackfill(userId, chatId);
  if (outcome.ok) return NextResponse.json({ queued: true });

  switch (outcome.reason) {
    case "not_found":
      return NextResponse.json({ error: "Chat not found" }, { status: 404 });
    case "disabled":
      return NextResponse.json(
        { error: "Memory is turned off for your account. Enable it in Settings → Character memory." },
        { status: 409 }
      );
    case "nothing_to_do":
      return NextResponse.json(
        {
          error: resume
            ? "Nothing left to resume — the build already covered this chat's history."
            : "This chat has no history to build memory from.",
        },
        { status: 409 }
      );
    default:
      return assertNever(outcome.reason);
  }
});
