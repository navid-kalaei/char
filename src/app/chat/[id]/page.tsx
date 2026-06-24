import { ChatRoom } from "../chat-room";

export const dynamic = "force-dynamic";

export default async function ChatPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  return <ChatRoom characterId={decodeURIComponent(params.id)} />;
}
