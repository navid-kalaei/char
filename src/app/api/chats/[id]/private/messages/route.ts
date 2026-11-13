import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { appendPrivateMessages, resolveChatRef } from "@/lib/chat/chats";
import { NOT_PRIVATE_CODE, PrivateMessagesBodySchema } from "@/lib/chat/private-chat";
import {
  privateChatsEntitled,
  privatePassLapsedResponse,
  privateTurnRecentlyStarted,
} from "@/lib/privacy/entitlement";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/chats/[id]/private/messages` — append `enc:v2:` envelopes to a
 * PRIVATE chat, in order (private-encrypted-chats.md §5.2). The browser
 * encrypts every message (its own turns, the streamed reply, the opener) and
 * stores it here; the server cannot open what it stores. Ciphertext only — the
 * schema admits nothing else — and no title, memory or stats text is derived.
 *
 * 201 `{ appended }` · 400 bad body · 403 `private_pass_lapsed` · 404 unknown / not yours · 409
 * `not_private` (a normal chat) · 409 `message_id_conflict` (an id already
 * exists anywhere — one answer whoever owns it; nothing written).
 */
export const POST = withUser(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const parsed = await readJsonBody(req, PrivateMessagesBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // A lapsed Privacy Pass makes the chat read-only (§11.2) — except the reply of
  // a turn that began before the lapse (privateTurnRecentlyStarted). A normal
  // chat is refused below as not_private, untouched by the pass.
  if (
    resolved.private &&
    !(await privateChatsEntitled(userId)) &&
    !(await privateTurnRecentlyStarted(userId, resolved.id))
  ) {
    return privatePassLapsedResponse();
  }
  const result = await appendPrivateMessages(userId, resolved.id, parsed.data.messages);
  switch (result.kind) {
    case "appended":
      return NextResponse.json({ appended: result.count }, { status: 201 });
    case "not_found":
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    case "not_private":
      return NextResponse.json(
        { error: "This chat isn't private.", code: NOT_PRIVATE_CODE },
        { status: 409 },
      );
    case "conflict":
      return NextResponse.json(
        { error: "A message with that id already exists.", code: "message_id_conflict" },
        { status: 409 },
      );
    default:
      return assertNever(result);
  }
});
