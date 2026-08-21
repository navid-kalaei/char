import { notFound, redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { castMemberUrl } from "@/lib/app-urls";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { unbornSheetRefs } from "@/lib/characters/creator-store";
import { resolveChatRef } from "@/lib/chat/chats";
import { ChatRoom } from "../../chat-room";

export const dynamic = "force-dynamic";

export default async function ChatSessionPage(
  props: {
    params: Promise<{ id: string; chatId: string }>;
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
  if (!lineage || !chat) notFound();
  // Birth gate — same as the active-chat page: an unborn character's chat URL
  // resumes its build instead of opening a half-written room.
  const unborn = await unbornSheetRefs(userId, lineage.id);
  if (unborn) redirect(castMemberUrl(unborn.ideaRef, unborn.memberRef));
  return <ChatRoom lineageId={lineage.id} requestedChatId={chat.id} />;
}
