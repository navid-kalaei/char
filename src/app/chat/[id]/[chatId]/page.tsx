import { ChatRoom } from "../../chat-room";

export const dynamic = "force-dynamic";

export default async function ChatSessionPage({
  params,
}: {
  params: { id: string; chatId: string };
}) {
  return (
    <ChatRoom
      characterId={decodeURIComponent(params.id)}
      requestedChatId={decodeURIComponent(params.chatId)}
    />
  );
}
