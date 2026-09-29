// /studio — the entry point, and it ALWAYS renders (hi-fi v3 §04): "Who are we
// creating today?" + search + the 3-recents cast row + the generable community
// grid — plus, since 2026-09-15, "Try with <name>" prompt starters under the
// search (openers that seed the top character's composer via `?prompt=`) and a
// "Recent work" row of the viewer's newest images: the studio's output used to
// be invisible on its own home, which read as a tool picker, not a workspace.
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
  loadRecentImages,
} from "@/app/studio/[characterRef]/load-studio";
import { MS_PER_DAY, displayNowMs } from "@/lib/now";
import { sampleStarterPrompts, seededRandom, STARTER_PROMPT_COUNT } from "@/lib/studio/suggestion-chips";
import { StudioHome } from "@/components/studio/studio-home";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudioHomePage() {
  const userId = await requireUserId();
  const [characters, community, recent] = await Promise.all([
    loadPickerCharacters(userId),
    loadCommunityCharacters(userId),
    loadRecentImages(userId),
  ]);

  return (
    <StudioHome
      characters={characters}
      community={community}
      recent={recent}
      // Sampled on the server so SSR and hydration agree (same rule as the
      // room's composer chips), seeded by the display-clock day so a reload
      // renders the same starters all day.
      starters={sampleStarterPrompts(
        STARTER_PROMPT_COUNT,
        seededRandom(`studio-home:${Math.floor(displayNowMs() / MS_PER_DAY)}`),
      )}
    />
  );
}
