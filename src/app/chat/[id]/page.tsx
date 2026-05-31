import { ChatRoom } from "../chat-room";

export const dynamic = "force-dynamic";

export default async function ChatPage({ params }: { params: { id: string } }) {
  return <ChatRoom characterId={decodeURIComponent(params.id)} />;
}
