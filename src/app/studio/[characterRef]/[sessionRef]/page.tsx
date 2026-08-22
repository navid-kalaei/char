// /studio/[characterRef]/[sessionRef] — the studio room. All data assembled
// server-side (load-studio.ts) and handed to the single client boundary.

import { notFound, redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { getLineage, resolveLineageRef } from "@/lib/characters/character-store";
import { isPublicId } from "@/lib/short-id";
import { studioUrl } from "@/lib/app-urls";
import { redirectToCanonical } from "@/lib/community/canonical";
import { resolveStudioSession } from "@/lib/studio/sessions";
import type { RawSearchParams } from "@/lib/url-params";
import { loadStudioRoom } from "@/app/studio/[characterRef]/load-studio";
import { StudioRoom } from "@/components/studio/studio-room";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudioSessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ characterRef: string; sessionRef: string }>;
  searchParams: Promise<RawSearchParams>;
}) {
  const userId = await requireUserId();
  const { characterRef, sessionRef } = await params;
  if (!isPublicId(characterRef)) notFound();
  const lineage = await resolveLineageRef(userId, characterRef);
  if (!lineage) notFound();
  if (!isPublicId(sessionRef)) redirect(studioUrl(characterRef));

  const data = await loadStudioRoom(userId, lineage.id, sessionRef);
  if (!data) {
    // §12 / §15.7: the LEAF is the address. Before falling back to this
    // character's active session, check whether the session simply lives under
    // a DIFFERENT character — until now that case redirected to the wrong
    // character's studio and silently dropped the session you asked for.
    const session = await resolveStudioSession(userId, sessionRef);
    const owner = session ? await getLineage(userId, session.characterLineageId) : null;
    // The ref inequality is load-bearing, not cosmetic: without it a room that
    // failed to assemble for any OTHER reason would 308 to its own URL forever.
    // A tombstoned owner is skipped too — resolveLineageRef refuses those, so
    // the canonical URL would itself 404.
    if (session && owner && !owner.deletedAt && owner.shortId !== characterRef) {
      redirectToCanonical(studioUrl(owner.shortId, session.shortId), await searchParams);
    }
    // Unknown/foreign session → back to the character's active one.
    redirect(studioUrl(characterRef));
  }

  return <StudioRoom {...data} />;
}
