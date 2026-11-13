import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { chatToWire, createNormalCopyOfChat, readChatMetaById, resolveChatRef, setAuthorsNote } from "@/lib/chat/chats";
import { isChatDeleted } from "@/lib/chat/chat-trash";
import {
  CIPHERTEXT_IN_PROMPT_CODE,
  containsCiphertext,
  CopyToNormalBodySchema,
  isPrivateChat,
  NOT_PRIVATE_CODE,
} from "@/lib/chat/private-chat";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Copies per user. Each writes a whole transcript (up to the private-chat
 *  bound) as new rows — a write-amplification brake, not a cost gate (no
 *  platform spend), so it fails open. Constants: no per-env posture. */
const COPIES_PER_MIN = 5;
const COPIES_PER_DAY = 100;

/**
 * `POST /api/chats/[id]/copy-to-normal` — "Copy into a normal chat" (§11.2):
 * the browser decrypted the PRIVATE chat and sends its transcript (and its
 * author's note) as plaintext, by the user's explicit act. Creates a NEW
 * normal chat on the same character and pinned snapshot; the private original
 * is untouched. Allowed when the pass has lapsed (it leaves the protected
 * state; it adds none).
 *
 * 201 `{ chat }` · 400 body / an `enc:v2:` envelope anywhere in it (the browser
 * must decrypt first) · 404 unknown / not yours / deleted · 409 `not_private` ·
 * 429 `rate_limited`.
 */
export const POST = withUser(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const parsed = await readJsonBody(req, CopyToNormalBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved || (await isChatDeleted(userId, resolved.id))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!isPrivateChat(resolved)) {
    return NextResponse.json({ error: "This chat isn't private.", code: NOT_PRIVATE_CODE }, { status: 409 });
  }
  const { title, authorsNote = "", messages } = parsed.data;
  if (containsCiphertext([title, authorsNote, ...messages.flatMap((m) => [m.content, ...(m.swipes ?? [])])])) {
    return NextResponse.json(
      { error: "The copy still holds encrypted text.", code: CIPHERTEXT_IN_PROMPT_CODE },
      { status: 400 },
    );
  }
  const rate = await checkRateLimit({
    bucket: "private_copy_out",
    subject: userId,
    perMin: COPIES_PER_MIN,
    perDay: COPIES_PER_DAY,
  });
  if (!rate.ok) {
    return NextResponse.json(
      { error: "Too many copies. Try again shortly.", code: "rate_limited", retryAfterSec: rate.retryAfterSec },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }
  const source = await readChatMetaById(userId, resolved.id);
  if (!source) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const copy = await createNormalCopyOfChat(
    userId,
    { lineageId: source.lineageId, characterId: source.characterId },
    {
      title,
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.hidden ? { hidden: true } : {}),
        ...(m.swipes ? { swipes: m.swipes, swipe_id: m.swipeId ?? 0 } : {}),
      })),
    },
  );
  const chat = authorsNote.trim() ? await setAuthorsNote(userId, copy.id, authorsNote) : copy;
  return NextResponse.json({ chat: chatToWire(chat) }, { status: 201 });
});
