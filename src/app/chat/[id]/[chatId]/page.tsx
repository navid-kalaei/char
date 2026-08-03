import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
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
    resolveLineageRef(userId, ref),
    resolveChatRef(userId, chatRef),
  ]);
  if (!lineage || !chat) notFound();
  return <ChatRoom characterId={lineage.id} requestedChatId={chat.id} />;
}
