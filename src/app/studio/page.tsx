// /studio — the entry point, and it ALWAYS renders (hi-fi v3 §04): "Who are we
// creating today?" + search + the 3-recents cast row + the generable community
// grid.
//
// It used to redirect a returning user straight into their last session, which
// made the only browse surface in the studio unreachable for exactly the people
// with the most characters, and broke "a URL renders the same page" — the same
// address showed the home to one visitor and a chat room to another (UI URL
// scheme §15.9). Resume is an affordance, not routing: the cast row sorts by
// last use and its first card resumes that character's active session.

import { requireUserId } from "@/lib/auth/current-user";
import {
  loadCommunityCharacters,
  loadPickerCharacters,
} from "@/app/studio/[characterRef]/load-studio";
import { StudioHome } from "@/components/studio/studio-home";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudioHomePage() {
  const userId = await requireUserId();
  const [characters, community] = await Promise.all([
    loadPickerCharacters(userId),
    loadCommunityCharacters(userId),
  ]);

  return <StudioHome characters={characters} community={community} />;
}
