import { ChatRoom } from "../../chat-room";

export const dynamic = "force-dynamic";

export default async function ChatSessionPage(
  props: {
    params: Promise<{ id: string; chatId: string }>;
  }
) {
  const params = await props.params;
  return (
    <ChatRoom
      characterId={decodeURIComponent(params.id)}
      requestedChatId={decodeURIComponent(params.chatId)}
    />
  );
}
