// /studio/[characterRef]/[sessionRef] — the studio room. All data assembled
// server-side (load-studio.ts) and handed to the single client boundary.

import { notFound, redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { isPublicId } from "@/lib/short-id";
import { studioUrl } from "@/lib/app-urls";
import { loadStudioRoom } from "@/app/studio/[characterRef]/load-studio";
import { StudioRoom } from "@/components/studio/studio-room";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudioSessionPage({
  params,
}: {
  params: Promise<{ characterRef: string; sessionRef: string }>;
}) {
  const userId = await requireUserId();
  const { characterRef, sessionRef } = await params;
  if (!isPublicId(characterRef)) notFound();
  const lineage = await resolveLineageRef(userId, characterRef);
  if (!lineage) notFound();
  if (!isPublicId(sessionRef)) redirect(studioUrl(characterRef));

  const data = await loadStudioRoom(userId, lineage.id, sessionRef);
  // Unknown/foreign/mismatched session → back to the character's active one.
  if (!data) redirect(studioUrl(characterRef));

  return <StudioRoom {...data} />;
}
