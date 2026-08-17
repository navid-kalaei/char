// /studio/[characterRef] — resume-or-create, then hand off to the canonical
// session URL (one page implementation, one URL per session).

import { notFound, redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { isPublicId } from "@/lib/short-id";
import { studioUrl } from "@/lib/app-urls";
import { activeOrNewSession } from "@/app/studio/[characterRef]/load-studio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudioCharacterPage({
  params,
  searchParams,
}: {
  params: Promise<{ characterRef: string }>;
  searchParams: Promise<{ prompt?: string }>;
}) {
  const userId = await requireUserId();
  const { characterRef } = await params;
  // Syntax guard first: a malformed (e.g. UUID) ref 404s without a query.
  if (!isPublicId(characterRef)) notFound();
  const lineage = await resolveLineageRef(userId, characterRef);
  if (!lineage) notFound();

  const session = await activeOrNewSession(userId, lineage.id);
  // Forward the `?prompt=` deep link — the session page's composer seeds
  // from it; a bare redirect would drop the query on the floor.
  const { prompt } = await searchParams;
  const suffix = prompt ? `?prompt=${encodeURIComponent(prompt)}` : "";
  redirect(studioUrl(characterRef, session.shortId) + suffix);
}
