import { notFound, redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { castMemberUrl } from "@/lib/app-urls";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { unbornSheetRefs } from "@/lib/characters/creator-store";
import { ChatRoom } from "../chat-room";

export const dynamic = "force-dynamic";

export default async function ChatPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ref = decodeURIComponent(params.id);
  const userId = await requireUserId();
  // [id] is the lineage's humane short id — the ONLY form this page resolves
  // (legacy UUID URLs retired by owner decision, 2026-08-03).
  // Also the one surface that opens a TOMBSTONED character's chats:
  // `?keep=chats` kept those conversations deliberately, and the chat pages are
  // the only way back to them (editing/publishing/studio all refuse a tombstone).
  const lineage = await resolveLineageRef(userId, ref, { includeDeleted: true });
  if (!lineage) notFound();
  // Birth gate: an UNBORN character (a draft cast member is still writing it)
  // has no chat room — resume its build instead of opening a half-written one.
  const unborn = await unbornSheetRefs(userId, lineage.id);
  if (unborn) redirect(castMemberUrl(unborn.ideaRef, unborn.memberRef));
  return <ChatRoom lineageId={lineage.id} />;
}
