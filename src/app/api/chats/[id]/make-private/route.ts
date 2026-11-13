import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { ChatChangedError, chatCrossingCounts, countChatMessages, hardDeleteChat, resolveChatRef } from "@/lib/chat/chats";
import { isChatDeleted } from "@/lib/chat/chat-trash";
import {
  COPY_MISMATCH_CODE,
  exceedsPrivateTranscriptBound,
  isPrivateChat,
  MakePrivateBodySchema,
  privateChatsEnabled,
  type MakePrivatePreflight,
  type MakePrivateRefusal,
  type MakePrivateResult,
} from "@/lib/chat/private-chat";
import { privateChatsEntitled, privatePassLapsedResponse } from "@/lib/privacy/entitlement";
import { publishedStateForChat } from "@/lib/community/published-chats";
import { LegalHoldError, legalHoldResponse } from "@/lib/community/legal-hold";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/** The bound a private chat can be copied out / published at (`too_long`). */
const tooLong = (c: { messageCount: number; transcriptChars: number }) =>
  exceedsPrivateTranscriptBound({ messages: c.messageCount, chars: c.transcriptChars });

/**
 * `GET /api/chats/[id]/make-private` — the "Make private" modal's preflight on
 * a NORMAL chat (§11.3). A legal hold is NOT revealed here: a held account
 * preflights like any other and is refused only at the delete.
 */
export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const chat = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!chat) return notFound();
  const [counts, published, entitled, deleted] = await Promise.all([
    chatCrossingCounts(userId, chat.id),
    publishedStateForChat(userId, chat.id),
    privateChatsEntitled(userId),
    isChatDeleted(userId, chat.id),
  ]);
  const reason: MakePrivateRefusal | undefined = !privateChatsEnabled()
    ? "unavailable"
    : isPrivateChat(chat)
      ? "already_private"
      : deleted
        ? "not_available"
        : !entitled
          ? "private_pass_lapsed"
          : tooLong(counts)
            ? "too_long"
            : undefined;
  const body: MakePrivatePreflight = {
    eligible: reason === undefined,
    ...(reason ? { reason } : {}),
    messageCount: counts.messageCount,
    imageCount: counts.imageCount,
    blockedImageCount: counts.blockedImageCount,
    published: published !== null && !published.removed,
  };
  return NextResponse.json(body);
});

const mismatch = (error: string) => NextResponse.json({ error, code: COPY_MISMATCH_CODE }, { status: 409 });

/**
 * `POST /api/chats/[id]/make-private` — finalize: the browser has created the
 * private chat `privateChatRef` and stored the sealed copy in it. Everything is
 * verified BEFORE anything is deleted; any refusal leaves the original whole,
 * so a retry after a failure is safe (and a retry after success 404s — the
 * original is gone). Then the original is HARD-deleted (`hardDeleteChat`:
 * unpublish + the chat and every table that held its text in ONE transaction,
 * only if its `version` is still `originalVersion`; images after the commit).
 *
 * 200 `{ ok, images }` · 400 body · 403 `private_unavailable` (switch off) /
 * `private_pass_lapsed` · 404 the original unknown / not yours / trashed /
 * already gone · 409 `copy_mismatch` (the copy is not a live private chat of
 * the same character with the same message count, or the original changed) ·
 * 409 `too_long` · 409 generic (legal hold).
 */
export const POST = withUser(async (req, { params }: Ctx, userId) => {
  if (!privateChatsEnabled()) {
    return NextResponse.json({ error: "Private chats aren't available yet.", code: "private_unavailable" }, { status: 403 });
  }
  const parsed = await readJsonBody(req, MakePrivateBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const [source, target] = await Promise.all([
    resolveChatRef(userId, decodeURIComponent((await params).id)),
    resolveChatRef(userId, parsed.data.privateChatRef),
  ]);
  if (!source || !target) return notFound();
  if (!(await privateChatsEntitled(userId))) return privatePassLapsedResponse();

  if (isPrivateChat(source)) return mismatch("This chat is already private.");
  // A TRASHED original is not refused here: a soft delete keeps every plaintext
  // row, so an original trashed mid-run (another tab) must still be hard-deleted
  // — refusing would report "made private" with the readable text left behind.
  // (The preflight does refuse to START on a trashed chat.)
  const targetTrashed = await isChatDeleted(userId, target.id);
  if (!isPrivateChat(target) || targetTrashed) return mismatch("The copy isn't a live private chat.");
  if (target.lineageId !== source.lineageId) return mismatch("The copy belongs to a different character.");
  // The server cannot read the copy, so the COUNT is its one content check
  // (the browser proved every message opens to the original's text). That
  // the original is still what the browser read is `originalVersion`'s job,
  // checked under the chat lock inside the delete.
  const [counts, targetCount] = await Promise.all([
    chatCrossingCounts(userId, source.id),
    countChatMessages(userId, target.id),
  ]);
  if (targetCount !== counts.messageCount) {
    return mismatch("The private copy doesn't match the original. Nothing was deleted — try again.");
  }
  if (tooLong(counts)) {
    return NextResponse.json(
      { error: "This chat is too long to make private.", code: "too_long" satisfies MakePrivateRefusal },
      { status: 409 },
    );
  }

  try {
    const result = await hardDeleteChat(userId, source.id, {
      deleteImages: parsed.data.deleteImages,
      expectVersion: parsed.data.originalVersion,
    });
    if (!result.deleted) return notFound();
    const body: MakePrivateResult = { ok: true, images: result.images };
    return NextResponse.json(body);
  } catch (err) {
    if (err instanceof ChatChangedError) {
      return mismatch("The original chat changed after it was copied. Nothing was deleted.");
    }
    if (err instanceof LegalHoldError) return legalHoldResponse();
    reportError("chat.make-private", err, { userId });
    return NextResponse.json(
      { error: "Couldn't remove the original. Your private copy is saved — try again.", code: "delete_failed" },
      { status: 500 },
    );
  }
});
