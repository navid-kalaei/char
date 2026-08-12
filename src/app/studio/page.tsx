// /studio — the entry point. A returning user lands straight on their last
// character + session (never a home screen as a blocker); only a first-time
// visitor sees the studio home (hi-fi v3 §04): "Who are we creating today?" +
// search + the 3-recents cast row + the generable community grid.

import { redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { studioUrl } from "@/lib/app-urls";
import { getLastStudioPointer } from "@/lib/studio/sessions";
import {
  loadCommunityCharacters,
  loadPickerCharacters,
} from "@/app/studio/[characterRef]/load-studio";
import { StudioHome } from "@/components/studio/studio-home";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudioHomePage() {
  const userId = await requireUserId();
  const last = await getLastStudioPointer(userId);
  if (last) redirect(studioUrl(last.characterShortId, last.sessionShortId));

  const [characters, community] = await Promise.all([
    loadPickerCharacters(userId),
    loadCommunityCharacters(userId),
  ]);

  return <StudioHome characters={characters} community={community} />;
}
