import { notFound, redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { castMemberUrl, chatUrl } from "@/lib/app-urls";
import { getLineage, resolveLineageRef } from "@/lib/characters/character-store";
import { unbornSheetRefs } from "@/lib/characters/creator-store";
import { resolveChatRef } from "@/lib/chat/chats";
import { redirectToCanonical } from "@/lib/community/canonical";
import type { RawSearchParams } from "@/lib/url-params";
import { ChatRoom } from "../../chat-room";

export const dynamic = "force-dynamic";

export default async function ChatSessionPage(
  props: {
    params: Promise<{ id: string; chatId: string }>;
    searchParams: Promise<RawSearchParams>;
  }
) {
  const params = await props.params;
  const ref = decodeURIComponent(params.id);
  const chatRef = decodeURIComponent(params.chatId);
  const userId = await requireUserId();
  // Both segments are humane short ids — the ONLY form this page resolves
  // (legacy UUID URLs retired by owner decision, 2026-08-03).
  const [lineage, chat] = await Promise.all([
    // The one surface that opens a TOMBSTONED character's chats:
    // `?keep=chats` kept these conversations deliberately, and this page is
    // the only way back to them (character editing/publishing all refuse).
    resolveLineageRef(userId, ref, { includeDeleted: true }),
    resolveChatRef(userId, chatRef),
  ]);
  // §12 / §15.7: the LEAF is the address; the parent segment is redundant
  // context. A chat that resolves under a WRONG-but-valid parent (a link saved
  // before the character was replaced) 308s to its canonical URL rather than
  // dead-ending in a 404 — same posture a stale slug gets, and
  // `redirectToCanonical` carries the whole query along (§11.9).
  if (!chat) notFound();
  if (!lineage || lineage.id !== chat.lineageId) {
    // FK-backed since 0065 and both reads are userId-scoped, so this resolves
    // in practice; a null here means the row moved out from under us, which is
    // a 404 like any other unaddressable chat.
    const owner = await getLineage(userId, chat.lineageId);
    if (!owner) notFound();
    redirectToCanonical(chatUrl(owner.shortId, chat.shortId), await props.searchParams);
  }
  // Birth gate — same as the active-chat page: an unborn character's chat URL
  // resumes its build instead of opening a half-written room.
  const unborn = await unbornSheetRefs(userId, lineage.id);
  if (unborn) redirect(castMemberUrl(unborn.ideaRef, unborn.memberRef));
  return <ChatRoom lineageId={lineage.id} requestedChatId={chat.id} />;
}
