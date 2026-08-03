import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { ChatRoom } from "../chat-room";

export const dynamic = "force-dynamic";

export default async function ChatPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ref = decodeURIComponent(params.id);
  const userId = await requireUserId();
  // [id] is the lineage's humane short id — the ONLY form this page resolves
  // (legacy UUID URLs retired by owner decision, 2026-08-03).
  const lineage = await resolveLineageRef(userId, ref);
  if (!lineage) notFound();
  return <ChatRoom characterId={lineage.id} />;
}
