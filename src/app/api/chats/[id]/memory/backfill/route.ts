import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { estimateBackfill, resumeBackfill, startBackfill } from "@/lib/memory/memory-backfill";
import { readJobsForChat } from "@/lib/memory/memory-jobs";
import { checkMemoryRateLimit, MEMORY_NO_CREDIT_MESSAGE } from "@/lib/memory/memory-extract-on-demand";
import { assertNever } from "@/lib/utils";
import { resolveChatRef } from "@/lib/chat/chats";
import { readJsonBody } from "@/lib/validation";
import { privateChatResponse, isPrivateChat } from "@/lib/chat/private-chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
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
 * under it, so neither verb can reach another user's chat.
 */
/** Optional POST body. `resume` is the only field, and omitting it means "full
 *  rebuild" — so a bare POST with no body at all stays valid. */
const BackfillBodySchema = z.object({ resume: z.boolean().optional() }).default({});

export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (isPrivateChat(resolved)) return privateChatResponse("Memory");
  const chatId = resolved.id;
  const estimate = await estimateBackfill(userId, chatId);
  if (!estimate) return NextResponse.json({ error: "Chat not found" }, { status: 404 });
  const jobs = await readJobsForChat(userId, chatId);
  return NextResponse.json({ estimate, jobs });
});

export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (isPrivateChat(resolved)) return privateChatResponse("Memory");
  const chatId = resolved.id;
  // `{ resume: true }` — the retry after a parked failure: re-enqueue WITHOUT the
  // rollback+rewind, so the build continues from the pointer and bills only the
  // remainder. A plain POST stays the full (re)build.
  //
  // It rides the BODY, not `?resume=1` (§10 A6 / S8): a flag that changes what a
  // mutation DOES belongs in the payload, and POST has one. The two sanctioned
  // query flags left are DELETE options (bodies are unreliable there) and
  // `?stream=`, which picks a response representation rather than an action.
  // NOTE the body is REQUIRED: readJsonBody 400s a bodyless POST (json() throws
  // on empty), so callers always send at least `{}` — the panel sends {resume}.
  const parsed = await readJsonBody(req, BackfillBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const resume = parsed.data.resume === true;
  const rate = await checkMemoryRateLimit(userId);
  if (!rate.ok) {
    return NextResponse.json(
      { error: "You’re starting memory builds too often. Try again in a moment.", code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
    );
  }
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
    case "insufficient_balance":
      return NextResponse.json({ error: MEMORY_NO_CREDIT_MESSAGE, code: "insufficient_credit" }, { status: 402 });
    default:
      return assertNever(outcome.reason);
  }
});
